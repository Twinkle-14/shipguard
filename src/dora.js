const round = (n) => (n === null ? null : Math.round(n * 100) / 100);
const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
const MIN = 60 * 1000;

// The four DORA metrics, calculated from deployment rows
function computeDora(deployments, days) {
  const live = deployments.filter((d) => d.status === "live");
  const failed = deployments.filter((d) => d.status === "rolled_back");
  const waiting = deployments.filter((d) => d.status === "pending_approval" || d.status === "canary");
  const finished = live.length + failed.length;

  const leadTimes = live.map(
    (d) => (new Date(d.live_at) - new Date(d.commit_time || d.created_at)) / MIN
  );
  // Recovery time = how long a bad release was exposed to traffic before it was rolled back
  const recoveries = failed
    .filter((d) => d.canary_started_at && d.rolled_back_at)
    .map((d) => (new Date(d.rolled_back_at) - new Date(d.canary_started_at)) / MIN);

  return {
    window_days: days,
    deployments_total: deployments.length,
    successful: live.length,
    rolled_back: failed.length,
    in_progress: waiting.length,
    deployment_frequency_per_day: round(live.length / days),
    lead_time_minutes: round(avg(leadTimes)),
    change_failure_rate: finished ? round(failed.length / finished) : null,
    mean_time_to_recovery_minutes: round(avg(recoveries)),
  };
}

module.exports = { computeDora };
