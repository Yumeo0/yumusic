// SPDX-License-Identifier: GPL-3.0-or-later
// Madmom feature extraction adapted from Rusty Music's crates/transcription/src/madmom.rs
// (https://github.com/rousseau/rusty-music). Segment decoding follows mir-aidj/all-in-one.
use std::{f64::consts::TAU, ops::Range};

use charon_audio::AudioBuffer;
use rustfft::{num_complex::Complex, FftPlanner};

use super::{Highlight, SAMPLE_RATE};

const FFT_SIZE: usize = 2048;
pub(super) const HOP: usize = 441;
pub(super) const BANDS: usize = 81;
pub(super) const LABELS: [&str; 10] = [
	"start", "end", "intro", "outro", "break", "bridge", "inst", "solo", "verse", "chorus",
];
const CHORUS: usize = LABELS.len() - 1;
const MIN_HIGHLIGHT_MS: usize = 8_000;

fn filters() -> Vec<Vec<(usize, f32)>> {
	let mut bins: Vec<_> = (-47..64)
		.map(|note| 440.0 * 2f64.powf(f64::from(note) / 12.0))
		.filter(|frequency| (30.0..=17_000.0).contains(frequency))
		.map(|frequency| (frequency * FFT_SIZE as f64 / SAMPLE_RATE as f64).round() as usize)
		.collect();
	bins.dedup();
	bins.windows(3)
		.map(|edges| {
			let [left, center, right] = [edges[0], edges[1], edges[2]];
			let weights: Vec<_> = (left..right)
				.map(|bin| {
					let weight = if bin < center {
						(bin - left) as f32 / (center - left) as f32
					} else {
						(right - bin) as f32 / (right - center) as f32
					};
					(bin, weight)
				})
				.collect();
			let total = weights.iter().map(|(_, weight)| weight).sum::<f32>();
			weights
				.into_iter()
				.map(|(bin, weight)| (bin, weight / total))
				.collect()
		})
		.collect()
}

pub(super) fn spectrogram(audio: &AudioBuffer, frames: Range<usize>, output: &mut Vec<f32>) {
	let filters = filters();
	assert_eq!(filters.len(), BANDS);
	let window: Vec<_> = (0..FFT_SIZE)
		.map(|i| (0.5 - 0.5 * (TAU * i as f64 / (FFT_SIZE - 1) as f64).cos()) / 32767.0)
		.collect();
	let fft = FftPlanner::new().plan_fft_forward(FFT_SIZE);
	let mut scratch = vec![Complex::default(); fft.get_inplace_scratch_len()];
	let mut spectrum = vec![Complex::default(); FFT_SIZE];
	let mut magnitudes = [0.0; FFT_SIZE / 2];
	let left = audio.data.row(0);
	let right = audio.data.row(1);
	let pcm = |sample: f32| {
		(f64::from(sample) * 32768.0)
			.round()
			.clamp(-32768.0, 32767.0)
	};
	for frame in frames {
		let offset = (frame * HOP) as isize - (FFT_SIZE / 2) as isize;
		for (i, bin) in spectrum.iter_mut().enumerate() {
			let sample = (offset + i as isize) as usize;
			let mono = match (left.get(sample), right.get(sample)) {
				(Some(&a), Some(&b)) => ((pcm(a) + pcm(b)) * 0.5).trunc(),
				_ => 0.0,
			};
			*bin = Complex::new(mono * window[i], 0.0);
		}
		fft.process_with_scratch(&mut spectrum, &mut scratch);
		for (magnitude, bin) in magnitudes.iter_mut().zip(&spectrum) {
			*magnitude = bin.norm() as f32;
		}
		output.extend(filters.iter().map(|filter| {
			let energy: f32 = filter
				.iter()
				.map(|&(bin, weight)| magnitudes[bin] * weight)
				.sum();
			(1.0 + energy).log10()
		}));
	}
}

pub(super) fn highlight(
	boundaries: &[f32],
	functions: &[[f32; LABELS.len()]],
	duration_ms: usize,
) -> Option<Highlight> {
	let mut chorus = None;
	let mut fallback: Option<(f32, Highlight)> = None;
	let mut start = 0;
	for end in section_ends(boundaries) {
		let scores =
			functions[start..end]
				.iter()
				.fold([0.0f32; LABELS.len()], |mut total, frame| {
					let peak = frame.iter().copied().fold(f32::NEG_INFINITY, f32::max);
					let probability = frame.map(|value| (value - peak).exp());
					let sum = probability.iter().sum::<f32>();
					for (acc, value) in total.iter_mut().zip(probability) {
						*acc += value / sum;
					}
					total
				});
		let (tag, &score) = scores
			.iter()
			.enumerate()
			.max_by(|a, b| a.1.total_cmp(b.1))?;
		let section = Highlight {
			start_ms: start * 10,
			end_ms: (end * 10).min(duration_ms),
			duration_ms,
			label: LABELS[tag],
		};
		let confidence = score / (end - start) as f32;
		start = end;
		if !confidence.is_finite()
			|| section.end_ms.saturating_sub(section.start_ms) < MIN_HIGHLIGHT_MS
		{
			continue;
		}
		if tag == CHORUS {
			chorus.get_or_insert(section);
		} else if matches!(section.label, "bridge" | "inst" | "solo" | "verse")
			&& fallback.as_ref().is_none_or(|(best, _)| confidence > *best)
		{
			fallback = Some((confidence, section));
		}
	}
	chorus.or_else(|| fallback.map(|(_, section)| section))
}

fn section_ends(logits: &[f32]) -> impl Iterator<Item = usize> + '_ {
	// All-In-One suppresses nearby peaks before searching for section boundaries.
	const MIN_BEAT_FRAMES: usize = 24;
	const SECTION_WINDOW: usize = 1200;
	let local_max = move |i: usize, radius: usize| {
		let neighbors = &logits[i.saturating_sub(radius)..(i + radius + 1).min(logits.len())];
		logits[i].is_finite() && neighbors.iter().all(|&point| logits[i] >= point)
	};
	(1..logits.len())
		.filter(move |&i| {
			logits[i] > -12.0
				&& logits[i] > logits[i - 1]
				&& local_max(i, MIN_BEAT_FRAMES)
				&& local_max(i, SECTION_WINDOW)
		})
		.chain((!logits.is_empty()).then_some(logits.len()))
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn selects_a_chorus_over_a_longer_verse() {
		assert_eq!(filters().len(), BANDS);
		let mut boundaries = vec![-20.0; 3200];
		boundaries[2200] = 4.0;
		let mut labels = vec![[0.0; LABELS.len()]; 3200];
		for (i, frame) in labels.iter_mut().enumerate() {
			frame[if i < 2200 { 8 } else { CHORUS }] = 3.0;
		}
		let section = highlight(&boundaries, &labels, 31_995).unwrap();
		assert_eq!(
			(section.label, section.start_ms, section.end_ms),
			("chorus", 22_000, 31_995)
		);
	}
}
