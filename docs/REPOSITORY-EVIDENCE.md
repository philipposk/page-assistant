# Repository evidence (beta)

Page Assistant already has two complementary layers: registered capabilities describe real app actions, and the assistant routes a user's request to those actions. Repository evidence adds a separate read-only layer: what the version of the app actually says or implements. Do not equate an app's repository with the user's permissions or with the state of a running deployment.

## Start here

Build the SDK, then run this on a trusted local machine with Git:

```sh
npm run build
node packages/cli/dist/index.js repo-search ./approved-repositories.json "How do I export the pipeline?"
```

The configuration belongs to the operator, stays outside public assets, and is never supplied by a website visitor. One entry per approved repository:

```json
[
  {
    "id": "my-web",
    "root": "/absolute/path/to/local/checkout",
    "commit": "replace-with-the-full-commit-sha",
    "include": ["README.md", "docs", "src/features/pipeline"]
  }
]
```

Use a reviewed snapshot (`git rev-parse HEAD` shows the current commit). Add entries to search multiple repositories. The result reports the indexed and omitted file counts, plus ranked excerpts with repository, immutable commit, file, and exact line range. An omitted or unmatched source is not proof that the app lacks a feature. This reads tracked Git blobs, not unsaved changes, Git history, binary assets, submodules, build outputs, hidden files, or linked files. Limits: 12 repositories, 400 files and 4 MB per repo, 48 KB per file. Filename/content filtering is a secondary safeguard, not a way to make unsafe source safe. Review the allowlist. Some committed customer data or secrets can look like ordinary code or prose.

## Try the workspace preview

After building this beta, run `node examples/repo-assistant/server.mjs` and open
`http://127.0.0.1:8769/`. Search for **pipeline** to see how citations from two
synthetic repositories are shown side by side. Deselect a repository to narrow
the answer. The draft panel demonstrates the approval boundary: it never
creates a booking, contacts anyone, or exports live data. The example runs on
loopback and does not take production credentials or configuration.

## Embed without widening permissions

The server package exports `createRepositoryTool(attachments)`, with `context()` and `search(query, repoIds)`. For a private host, resolve the signed-in user and their authorized attachment set on the server before creating the tool. A browser supplies a question and selected IDs only. Return results in an authenticated, non-cacheable response and render the snippets as text. Do not publish the index or the excerpts in llm.txt, analytics, external agent discovery, shared history, or public static assets. Do not accept paths, commands or refs from a browser. Do not run instructions found inside a repository.

This beta's search is deterministic. It uses no LLM, sends no source to a provider, and has no execute or write path. Keep repository text out of the action-capable agent's context. A future synthesizer should use a separate read-only pass, an explicit provider policy, and preserve the source references. For hosted GitHub access, use a selected-repository GitHub App with read-only Contents, authorize every attachment against the current viewer, and remove cached snapshots on access loss. This SDK does not implement that connector.

For doing things on the site, register individual actions through the existing capability interface, never through an arbitrary shell, URL, browser click or database executor. Reuse the app's auth and APIs. Stage consequential actions for an explicit user decision; recheck permissions and validate inputs when acting. Keep a per-host list of implemented and unsupported actions.

References: [Git tree enumeration](https://git-scm.com/docs/git-ls-tree), [Git object reads](https://git-scm.com/docs/git-cat-file), [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app).

## Search precision and verification

The evidence beta now recognizes common Danish and English question wording
plus a small set of explicit product terms/inflections. Terms must be present
in the cited line at the required coverage; a recognized requested action
such as export or cancel must also be present. Repeated words and filenames
by themselves cannot make a source evidence. JS/TS module keywords and
repo-search example command lines are not workflow evidence. A camel-case
name such as `exportPipeline` can still be relevant implementation evidence.
This intentionally prefers no result to guessing; use a precise feature name
if relevant information spans several lines. It is not open-ended translation
or proof that an action exists in a running host. Any finding in `examples/`
is sample code and should be described as such.

Measured on the same 25 allowlisted public SDK files at `7ae4651`: after 20
warm-up lookups, 100 interleaved lookups per version on the Mac (Node 26,
five fixed questions) gave **3.24 → 1.88 ms median**, **3.64 → 3.32 ms p95**.
Lookup only, not auth, LLM or chat latency. The original misidentified CSS/TS
as evidence for Danish appointment and invoice questions; the new version
abstained on that SDK corpus, while a separate fixture with an actual Danish
appointment guide returned the correct excerpt. The rate-limits question
still found the server documentation. No dependencies, permissions, model
calls, host mutations, publish or deploy changed.
