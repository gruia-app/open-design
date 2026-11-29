# Jenkins onboarding

`Jenkinsfile` pins the shared `simplia-ci` library. `ci/app.yml` defines
verification for this workspace. It has no deployment target.

## ONNX Runtime installation

The frozen install sets `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` for that command.
The Linux workers use the CPU binaries bundled with `onnxruntime-node`.
The setting prevents its optional CUDA download, which returned HTTP 404 in
[PR-8/2](https://jenkins.b2btestingmarketing.business/job/simplia/job/open-design-auto/job/PR-8/2/).
Other dependency install scripts still run. The lockfile stays frozen.
This setting applies only to Jenkins installation, without changing release installs.

## Worker pool

`Jenkinsfile` and `ci.resources.build_pool_label` pin builds to Contabo2 workers.
[PR-8/4](https://jenkins.b2btestingmarketing.business/job/simplia/job/open-design-auto/job/PR-8/4/)
ran on a non-Contabo2 worker. Its Security Scan stopped at an interactive sudo prompt.
The pin matches the label of the other open-design PR builds.

## Daemon test shards

The daemon suite keeps `fileParallelism: false`, so one Vitest process runs
its 887 files one after another. That took 67-75 min in PR-5/3, PR-6/3,
PR-7/3 and PR-1/4. The test stage now splits it into three
`vitest --shard=k/3` commands. With `ci.parallel_test_lanes`, those three
commands run together as the first batch of three lanes.

Each lane gets a private `TMPDIR`. Each daemon test file already runs in its
own forked process, with its own data dir and port 0. The commands that start
local runtimes or write under the repo `.tmp` tree use `parallel_group: serial`.

The shards declare `profile: fast`. The pinned library skips test commands
without that profile unless `ci.heavy_tests.enabled` is true. PR-8/6 shows the
effect: its Test stage reported SUCCESS in 0 s with all 27 commands skipped.

## Workflow lint tools

The install stage provides actionlint 1.7.12 and ShellCheck 0.11.0 in
`PNPM_HOME`. These versions match `.github/workflows/ci.yml`.
Each lint command restores `PNPM_HOME` at the front of `PATH`.

The manifest supports Linux x64 and arm64 archives. It checks each archive
against its pinned SHA-256 before extraction. Downloads and installation use
build-owned directories and require no administrator permissions.

The worker must still provide Playwright's OS libraries. This tool installation
does not replace the workflow lint, test, build, browser, or security gates.

## Activate the job

The platform custodian must onboard `gruia-app/open-design` in
`jenkins-platform` using its supported helper. Do not add the catalog row by
hand. From a reviewed platform checkout, with the existing protected webhook
secret:

```sh
python3 scripts/ops/onboard_jenkins_repo.py gruia-app/open-design \
  --job open-design --branch main \
  --secret-file "$HOME/.config/jenkins-webhook-audit/canonical-secret"
```

The helper must verify HMAC rejection and a fresh GitHub ping before it writes
`casc/jobs.groovy`. Review that diff in a platform PR. The custodian activates
the catalog through the existing controller procedure. A source PR alone does
not create a Jenkins job.

If the public receiver rejects the execution host, follow the scoped
controller-loopback procedure in `jenkins-platform/docs/GITHUB_WEBHOOK_AUDIT.md`.
That route requires the controller custodian's existing authority. Do not
change the ingress allowlist or fabricate an authority file.

Land these app files on `main` through the repository's review and merge gates.
Then confirm `jenkins-read effective-scm simplia/open-design-auto` points to
`gruia-app/open-design`, branch `main`, script `Jenkinsfile`. Reindex through
the supported platform control plane so existing PRs are discovered.

## Recover the security PRs

The heads observed on 2026-10-19 were:

| PR | Dependency | Head |
| --- | --- | --- |
| [#4](https://github.com/gruia-app/open-design/pull/4) | sharp | `81cdf2bd1ca234dcedfe4c940eb56774affe9175` |
| [#5](https://github.com/gruia-app/open-design/pull/5) | esbuild, tools/serve | `f4b54d888276ad06488df31090b5802762c77131` |
| [#6](https://github.com/gruia-app/open-design/pull/6) | esbuild, tools/dev | `61af1de742a0d1f582c488e12efd041b8a7105ae` |
| [#7](https://github.com/gruia-app/open-design/pull/7) | vitest | `9b7f74e99ff7e2d3b60a28ddf489e58bacd3d38e` |

After the base files land, refresh those branches through the existing
Dependabot update/rebase flow if their trees lack the Jenkins entrypoint.
Record the new head before requesting verification. A result on an old head
does not validate the replacement.

Verify `continuous-integration/jenkins/pr-head` on each current head and retain
the build URL. Full tests, builds and security checks run on Jenkins workers,
never on T3. Do not merge these dependency updates until their required gates
pass. Onboarding is complete only when the live job exists and all four PRs
publish this context on their current heads.
