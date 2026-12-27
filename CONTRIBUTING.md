# Contributing

Thanks for contributing to AgentSociety.

## Where to contribute

| Platform                                     | Role                                                            |
| -------------------------------------------- | --------------------------------------------------------------- |
| **GitLab** (`git.fiblab.net`)                | Primary remote — MRs, CI pipelines, Docker build, GitHub mirror |
| **GitHub** (`tsinghua-fib-lab/AgentSociety`) | Public mirror — Issues, Discussions, Dependabot, CodeQL         |

Open merge requests on GitLab for code changes. GitHub Issues/Discussions are fine for public bug reports and questions.

## Quick start

- **Bug report / feature request**: [GitHub Issues](https://github.com/tsinghua-fib-lab/AgentSociety/issues)
- **Code changes**: open a Merge Request on GitLab with a clear summary and test plan
- **Questions**: [GitHub Discussions](https://github.com/tsinghua-fib-lab/AgentSociety/discussions)

## Active scope

CI, security scanning, and dependency bots focus on **AgentSociety 2** only:

- `packages/agentsociety2/` and `examples/v2/daily_mobility/`
- `scripts/ci/` and the workspace manifests
- `extension/`
- `frontend/`

Legacy packages (`packages/agentsociety`, `agentsociety-community`, `agentsociety-benchmark`, `packages/agentsociety/docs`) are out of active CI scope. See [`.github/agentsociety2-scope.yml`](./.github/agentsociety2-scope.yml).

## Development setup

- **Python**: 3.11.5 through 3.13
- **Package manager**: [uv](https://docs.astral.sh/uv/)

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh

# From the workspace root, install the locked SDK development environment
uv sync --locked --package agentsociety2 --no-default-groups --extra dev
# For Sphinx builds, add --python 3.13 --extra docs to the command above.
# On older Python versions the docs extra installs no documentation tools.
```

### Extension and frontend

Use the Node version in each project's `.nvmrc`. From the repository root, install each project from its own lockfile.

```bash
(cd extension && npm ci)
(cd frontend && npm ci)
make ci-extension ci-frontend
```

Run `npm run dev` in the project you are editing. To reproduce CI dependency reports, run `npm audit --audit-level=high --registry=https://registry.npmjs.org` in each directory. The configured mirror may not provide the audit endpoint.

## Maintainer triage

In a repository session, invoke `$agentsociety-maintain` to review bot PRs and CodeQL findings, validate targeted fixes in a new local branch, and prepare the changes for review. The skill includes commands for read-only GitHub intake, image smoke tests and before/after measurements. [Maintenance skill](.agents/skills/agentsociety-maintain/SKILL.md)

Treat mirror PRs as review inputs. Start a local maintenance branch from `develop`. After local tests and diff review, integrate the verified changes into `develop`, the branch for online packaging and testing. Check the GitLab pipeline for the candidate commit and, for image changes, test its build in the Coder test workspace. Once the candidate passes online verification, open the GitLab MR directly from `develop` into `main` and keep the source branch after merge. Record the verified commit SHA in the MR so reviewers can track later pushes to `develop` without maintaining a separate review branch. [CI and Coder testing](scripts/ci/README.md)

The SDK manifest and root `uv.lock` form one workspace. Run `uv lock --check` before using a frozen CI install.

## Pull request checklist

- **Scope**: keep changes focused; avoid unrelated refactors
- **Docs**: update README / CHANGELOG / CONTRIBUTING when behavior or workflow changes
- **Tests**: add or update tests for behavior changes
- **Telemetry**: set `MEM0_TELEMETRY=False` and `ANONYMIZED_TELEMETRY=False` in test environments
- **Lockfiles**: run `uv lock` when changing Python dependencies

## Branch names

Use a short, lowercase purpose prefix and a descriptive slug: `feat/<topic>`, `fix/<topic>`, `docs/<topic>`, or `chore/<topic>`. Use `release/X.Y.Z` for release branches. For example: `docs/as2-release-polish`. Avoid temporary status names such as `ready` or `final`; keep local recovery branches separate from review branches.

GitHub is a mirror of the primary GitLab repository. Repository rules and CI maintenance are described in [the GitHub guide](./.github/MAINTENANCE.md).

## Commit conventions

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
type(scope): description
```

- **Types**: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `ci`
- **Scopes**: `agent`, `env`, `extension`, `frontend`, `backend`, `cli`, etc.

PR descriptions should include **Summary**, **Test plan**, and **Breaking changes** (if any).

## Changelog and versions

[CHANGELOG.md](./CHANGELOG.md) is the curated source for both GitLab and GitHub release notes. It follows [Keep a Changelog 2.0.0](https://keepachangelog.com/en/2.0.0/): maintain `Unreleased`, dated releases in newest-first order, comparison links, and the six categories `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`, `Security`. Omit empty categories. Put performance improvements under `Changed`, explain dependency changes by their user impact, and mark incompatible changes with **Breaking:** plus upgrade instructions. Keep the historical v1 archive separate from AS2 policy.

The SDK and extension use independent [Semantic Versions](https://semver.org/spec/v2.0.0.html):

| Change | SDK example | Extension example |
| --- | --- | --- |
| Compatible fixes | `2.10.1` → `2.10.2` | `1.8.1` → `1.8.2` |
| Compatible new functionality | `2.10.1` → `2.11.0` | `1.8.1` → `1.9.0` |
| Incompatible public API or configuration | Increment major; document migration | Increment major; document migration |

Only bump a component when it changes. SDK versions must match in `packages/agentsociety2/pyproject.toml`, `agentsociety2/__init__.py` and the root `uv.lock`; extension versions must match in `extension/package.json` and both root version fields in its `package-lock.json`. The frontend is private and is not separately published. A stable tag is exactly `agentsociety2-vX.Y.Z`, matching the SDK; each release entry states the bundled extension version. The current publication workflows accept stable releases only. Prerelease tags require a separate PyPI/VSIX and hosted-release policy before enabling them.

[git-cliff](https://git-cliff.org/docs/configuration/git/) remains an optional drafting tool. Review `git-cliff --unreleased` and copy useful entries into the curated changelog; do not overwrite its historical entries with generated commit subjects. No git-cliff installation is required by CI. Both hosts extract the exact tag's existing section using the same dependency-free script:

```bash
python scripts/ci/release.py check
python scripts/ci/release.py notes --tag agentsociety2-vX.Y.Z
```

## Release process

1. Create `release/X.Y.Z` from `main`; choose SDK and extension versions using the rules above.
2. Update the SDK manifest and runtime version together; run `uv lock` at the repository root. If the extension changes, update its manifest and both root version fields in `package-lock.json`, then verify installation with `npm ci`.
3. Move the reviewed `Unreleased` entries into `## [X.Y.Z] - YYYY-MM-DD`, add the SDK/extension version summary and comparison link, and leave a new `Unreleased` section for future changes. Do not invent a release date in advance or reuse a published tag.
4. Run `make check`, `make ci-docs-build`, `make ci-docs-browser` and `make ci-package`. Preview the exact release notes and validate all metadata:

   ```bash
   python scripts/ci/release.py check --tag agentsociety2-vX.Y.Z
   python scripts/ci/release.py notes --tag agentsociety2-vX.Y.Z
   ```

5. After review and merging the release changes to `main`, create an annotated tag and push it to the primary GitLab remote:

   ```bash
   git tag -a agentsociety2-vX.Y.Z -m "AgentSociety 2 X.Y.Z"
   git push origin agentsociety2-vX.Y.Z
   ```

6. GitLab validates release metadata and runs SDK, extension, frontend, documentation, packaging and CodeQL gates, creates its Release, and mirrors the tag to GitHub when `GITHUB_DEPLOY_KEY` is configured. GitHub validates the same metadata and common checks, builds Python distributions and the VSIX, then publishes PyPI and a GitHub Release with those artifacts. Both Release pages use the same curated notes. Publishing still requires the configured mirror credential, PyPI trusted publisher/environment and repository permissions; local checks do not prove these hosted settings are configured.

Versions, tags and repository changelog commits are **not automatically created**. This keeps the version choice and release timing in the review process; pushing the approved stable tag triggers the publication steps. A rerun may complete failed publication steps, but published versions and tags must never be overwritten.

Local VSIX without tagging:

```bash
cd extension && npm run package:check
# or from repo root: make package-extension
```

## CI overview

| Check             | Workflow                      |
| ----------------- | ----------------------------- |
| Python lint/test  | `ci.yml`                      |
| Extension         | `extension-ci.yml`            |
| Frontend          | `frontend-ci.yml`             |
| Documentation     | `docs-ci.yml`                 |
| Dependency review | `dependency-review.yml` (PRs) |
| CodeQL            | `codeql.yml` (scoped paths)   |
| Publish on tag    | `agentsociety2-publish.yml`   |

GitHub Actions and GitLab CI call the same root Makefile targets. SDK pull requests test Python 3.12. On main and develop, SDK changes run the full offline suite on Python 3.11–3.13. Run `make ci-python-test` locally for the full suite on your interpreter. Their correspondence, offline test settings, and pinned CodeQL runner are documented in [scripts/ci/README.md](./scripts/ci/README.md). CI configuration checks detect drift between the two platforms.

Local checks before pushing (install Python dev/docs dependencies and both Node projects first):

```bash
cd frontend && npx playwright install chromium
# Return to the repository root:
cd ..
make check
make ci-docs-build ci-docs-browser
```

`make check` runs CI configuration checks, Python lint/types/offline tests, generated OpenAPI types, extension checks, and frontend lint/build/browser tests. Browser regressions run locally during development; GitHub and GitLab CI retain frontend lint/build, SDK and extension checks, strict bilingual documentation builds, and release validation. CI does not install or run browsers. Run the [extension Webview suite](extension/docs/DEVELOPMENT.md#测试与检查) separately after changing the workbench UI. Use `make check-frontend` for frontend-only checks and `make ci-docs-browser` after changing documentation interactions. Network tests are opt-in; the default suite uses no model credentials. `AS2_PYTHON` selects an existing Python environment, while `PLAYWRIGHT_CHROMIUM_EXECUTABLE` selects an existing Chromium installation. Run `make ci-package` separately to check the SDK distributions.

Extension-only iteration: `make dev` / `make rebuild` (see `make help`). Frontend has aggregate `make lint-frontend` / `make build-frontend` targets but no dev-watch target — run `npm run dev` inside `frontend/`.

## Code style

Write Chinese docstrings for public SDK interfaces. Use Sphinx fields such as `:param name:`, `:returns:` and `:raises ValueError:` to explain units, boundary conditions and failure cases. Keep type information in annotations. Update the [English translations](READTHEDOCS.md) for pages generated by autodoc.

For SDK code that parses model output, validates analysis artifacts, or writes workspace state, start with the existing helpers and examples in the [development guide](packages/agentsociety2/docs/development.rst).

```bash
cd packages/agentsociety2
uv run ruff check .
uv run ruff format .
uv run mypy tests/ --follow-imports=skip
```

Install the optional hooks with `pre-commit install`. Ruff checks the SDK, CI scripts, and Daily Mobility example with the version pinned in `uv.lock`.
