// Shared library pin: the same reviewed jenkins-platform main commit that the
// design repo (same product) runs green on contabo2. Pin 0b6c0e64 had a fixed
// 90-minute outer deadline. PR-9 build 7 spent about 80 minutes in Test alone
// and the deadline aborted it before Build, E2E and Security Scan.
@Library('simplia-ci@8b024ded18b7b8c9cb3fc68f5f6fa12978f3fc8b') _

// Allow the full profile to finish; retain all per-stage limits and gates.
simpliaPipeline(
  manifest: 'ci/app.yml',
  agentLabel: 'capacity-host-id-contabo2 && linux-docker-large && !controller',
  executionTimeoutMinutes: 210
)
