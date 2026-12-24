// Shared library pin: a reviewed main commit of the CI library that keeps a
// build queued while it waits for a machine; older pins aborted it at 45 min.
// Pin 0b6c0e64 had a fixed
// 90-minute outer deadline. PR-9 build 7 spent about 80 minutes in Test alone
// and the deadline aborted it before Build, E2E and Security Scan.
@Library('simplia-ci@98c9f0b4ee3c52332267ead4923fc536493cbfc4') _

// Allow the full profile to finish; retain all per-stage limits and gates.
simpliaPipeline(
  manifest: 'ci/app.yml',
  agentLabel: 'capacity-host-id-contabo2 && linux-docker-large && !controller',
  executionTimeoutMinutes: 210
)
