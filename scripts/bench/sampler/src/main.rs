//! External process-tree sampler for the desktop benchmarks.
use serde_json::json;
use std::collections::HashSet;
use std::time::{Duration, Instant};
use sysinfo::{Gpus, Pid, ProcessRefreshKind, ProcessesToUpdate, System};

fn descendants(root: Pid, parents: &[(Pid, Option<Pid>)]) -> Vec<Pid> {
    let mut ids = HashSet::from([root]);
    loop {
        let count = ids.len();
        for &(pid, parent) in parents {
            if parent.is_some_and(|p| ids.contains(&p)) {
                ids.insert(pid);
            }
        }
        if count == ids.len() {
            break;
        }
    }
    let mut ids: Vec<_> = ids.into_iter().collect();
    ids.sort_unstable();
    ids
}

fn refresh(system: &mut System, root: Pid, gpu: bool) -> Result<Vec<Pid>, &'static str> {
    // Rediscover WebView helpers on every sample. Counting threads as processes
    // would multiply the resident set on platforms that enumerate both.
    let tree = ProcessRefreshKind::nothing().without_tasks();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, tree);
    let parents: Vec<_> = system
        .processes()
        .iter()
        .map(|(&pid, process)| (pid, process.parent()))
        .collect();
    let ids = descendants(root, &parents);
    let mut counters = tree.with_cpu().with_memory();
    if gpu {
        counters = counters.with_gpu_usage();
    }
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&ids), true, counters);
    if system.process(root).is_none() {
        return Err("Benchmark process exited during sampling");
    }
    Ok(ids)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let root = Pid::from_u32(args.next().ok_or("Missing PID")?.parse()?);
    let window = Duration::from_secs(args.next().ok_or("Missing duration")?.parse()?);
    // Some hosts without an adapter return zero for every process.
    let gpu = matches!(args.next().as_deref(), Some("gpu" | "all"))
        && Gpus::new_with_refreshed_list().is_ok_and(|adapters| !adapters.is_empty());
    let mut system = System::new()?;
    let interval = Duration::from_millis(500);
    // Prime delta-based counters before taking the baseline.
    refresh(&mut system, root, gpu)?;
    std::thread::sleep(interval);
    let mut start = None;
    loop {
        let ids = refresh(&mut system, root, gpu)?;
        let now = Instant::now();
        let elapsed = now.duration_since(*start.get_or_insert(now));
        let processes: Vec<_> = ids
            .iter()
            .filter_map(|&id| system.process(id))
            .map(|p| {
                json!({
                    "pid": p.pid().as_u32(),
                    "rss": p.memory(),
                    "cpuMs": p.accumulated_cpu_time(),
                    "gpuPct": p.gpu_usage().filter(|v| gpu && v.is_finite() && *v >= 0.),
                })
            })
            .collect();
        println!(
            "{}",
            json!({"time": elapsed.as_secs_f64() * 1000., "processes": processes})
        );
        if elapsed >= window {
            break;
        }
        std::thread::sleep(interval);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn includes_new_generations_once_and_excludes_siblings() {
        let pid = Pid::from_u32;
        let tree = [
            (pid(5), Some(pid(4))),
            (pid(3), Some(pid(1))),
            (pid(4), Some(pid(2))),
            (pid(2), Some(pid(1))),
        ];
        assert_eq!(descendants(pid(2), &tree), vec![pid(2), pid(4), pid(5)]);
    }

    #[test]
    fn samples_a_live_process_without_gpu_access() {
        let mut system = System::new().unwrap();
        let root = Pid::from_u32(std::process::id());
        let ids = refresh(&mut system, root, false).unwrap();
        assert!(ids.contains(&root));
        assert!(system.process(root).unwrap().memory() > 0);
    }
}
