# Desktop benchmarks

Use the [desktop build prerequisites](setup.md#source-checkout-and-prerequisites)
and a graphical session with a working media runtime. Run from the repository root.

```sh
bun run bench --list
bun run bench                              # All 12 local scenarios
bun run bench startup --runs 5
bun run bench interaction playback controls
bun run bench idle playing --seconds 15
bun run bench playing --resource gpu
bun run bench idle --resource memory
bun run bench playing --resource cpu
```

The runner builds a production Vite bundle and an optimized Tauri executable
under `src-tauri/target/benchmark`. Build time is excluded. Each run opens a
window, performs one scenario and exits. The first build can take several
minutes. Use `--skip-build` for repeated measurements of the same executable.
Rebuild after changing code.

On Windows, benchmark windows run on a separate, inactive desktop by default
so they cannot take focus. Progress stays in your terminal. Use
`bun run bench startup --show-ui` to watch a run on your current desktop.
If Windows cannot create the desktop, the runner stops and suggests this option.
On macOS and Linux, windows still open on your current desktop. When watching
a run, keep the window visible and avoid interacting with it.

Each launch uses a separate temporary directory, a signed-out profile, muted
playback and disabled updates, autoplay and watch history. The macOS WebView
uses private browsing. Local scenarios block remote app fetches and use
generated data. They need no YouTube account or music files. The first launch
may still warm OS and WebView runtime caches. A fresh profile does not flush
those caches.

## What each scenario measures

Every name below works on its own with `bun run bench NAME`. UI timings include
a rendering opportunity after the expected DOM change. The driver dispatches
input and clicks in the WebView, so OS input latency and display scanout are
outside these measurements.

| Name          | Workload and timing boundaries                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startup`     | Immediately before spawning Tauri to the rendered search box and navigation. Also records first contentful paint when the WebView provides it.                                  |
| `interaction` | Launch to the first successful search input response. Also measures just the interval from entering text to rendering the matching search option.                               |
| `library`     | Click Playlists to a cached library of 100 playlists, then open a 2,000-track playlist from storage and wait for its first virtual rows.                                        |
| `search`      | Filter those tracks to one known result and clear the query, measuring each render separately.                                                                                  |
| `scroll`      | Scroll through the virtual list for two seconds. Reports animation callbacks per second, p95 frame interval and percentage of intervals exceeding 33.3 ms.                      |
| `playback`    | Click Play all to the media element's `playing` event and to observed clock progress. Uses a silent PCM WAV through the download index, Tauri asset protocol and actual player. |
| `controls`    | Pause, resume, seek via Page Up and skip to a different file. Each ends on the corresponding media event.                                                                       |
| `queue`       | Show the populated queue during playback and shuffle upcoming tracks, waiting for changed visible rows.                                                                         |
| `downloads`   | Send two 512 KiB chunks over IPC, commit a file, check its indexed size and remove it. Excludes remote transfer and fixture encoding.                                           |
| `wrapped`     | Run the recap calculation on 10,000 synthetic listens. Excludes metadata services and soundtrack analysis.                                                                      |
| `idle`        | Sample the app on the signed-out home screen.                                                                                                                                   |
| `playing`     | Sample during local playback with the large playlist open and verify the media clock keeps advancing.                                                                           |

### Optional live scenarios

These contact YouTube from a fresh signed-out profile. Public content,
network speed, region, account requirements and rate limits affect the results.
For `stream`, pass the same public video ID when comparing builds.

```sh
bun run bench home
bun run bench online-search
bun run bench stream --video-id KULEu9Z52sg --runs 3
```

- `home` measures launch to the first home feed section with recommendations.
- `online-search` submits “piano” and waits for a successful, nonempty result count.
- `stream` uses the normal stream resolver, buffering and playback path. It
  records the same two milestones as `playback`. Both tests verify media
  progress. Neither measures sound at a physical speaker.

## Resource counters

The same Rust sampler runs on Windows, Linux and macOS. The runner builds
it automatically when you select `idle` or `playing`. It uses `sysinfo` to
follow the launched PID and its descendants, including child WebViews. The
sampler runs outside YuMusic and requires no shell scripts or monitoring tools.

After a one-second settling period, the sampler primes the counters and
collects a baseline. `--seconds` sets the minimum sampling window from 2 to
60 seconds, default 5. Samples are at least 500 ms apart. Short spikes and
processes that exit between samples can be missed.

- CPU is the change in user and kernel CPU time across consecutive samples
  divided by wall time and logical processor count. 100% represents the machine's
  full CPU capacity. Reports the time-weighted mean and peak interval.
- Memory is summed resident memory in MiB, with mean and peak values.
  Shared pages can be counted in several processes.
- GPU usage sums the available per-process percentages for each interval.
  Concurrent engines or devices can push the total above 100%. The mean is
  weighted by measured time. The peak is the highest interval total. Availability
  depends on the system and driver. If no counter is available, the default
  report omits GPU fields and prints a warning. Selecting only `--resource gpu`
  makes missing counters an error.

Compare runs on the same platform. Services launched outside the process
tree, including some system-managed WebKit helpers, are excluded. To test
the sampler independently, run
`cargo test --locked --manifest-path scripts/bench/sampler/Cargo.toml --target-dir .cache/bench/sampler`.

## Reports and comparisons

```sh
bun run bench startup playback --warmup 1 --runs 20 --out .cache/before.json
# After changing the app, repeat with a separate output file.
bun run bench startup playback --warmup 1 --runs 20 --out .cache/after.json
```

Each scenario defaults to three measured launches with no discarded warmup.
The console prints the median and nearest-rank p95. With fewer than 20 samples
that p95 is the maximum. Keep the same power mode, window visibility, display
refresh rate, workload and host, and avoid competing builds during comparisons.
On Windows, compare runs with the same `settings.isolatedDesktop` value.

The default report at `.cache/bench/results.json` is replaced on each invocation.
It includes host and checkout details, options, individual metrics, raw resource
samples, counts, min, mean, median, p95 and max. Time values use milliseconds.
The checkout revision reflects the working checkout at run time, which can
differ from a reused executable. A failed scenario records an error and stops
its remaining repetitions. The runner continues with other selections and
exits nonzero on any failure. Run `bun test scripts/bench` for the harness tests.
