# Prepare a release candidate

CI runs this job on Linux once all three client and relay jobs have passed. Pull requests
exercise the same build. Only a push to main uploads the candidate. A failed check blocks
that job. The existing required branch checks remain unchanged. A maintainer can separately
make the package job required once it has run.

Run `npm test` and `node tools/candidate/build.mjs` from a clean Linux or macOS checkout
with Git, stable Rust, Node 24, npm and tar. Use a fresh checkout for a repeat build. The output folder
is keyed by commit and the script refuses to overwrite an existing one.

For an authorized release, download the artifact for the reviewed main commit.
Compare the CI commit with source.json and check the package in the downloaded directory.

```sh
shasum -a 256 -c *.sha256
tar -tzf *.tgz
tar -tzf mp-host-*.tar.gz
```

The package files contain the CLI, MCP adapter, local read-only board and public documentation.
Experimental checkout tools are excluded. The tarball has no publisher signature.
Review the version, provenance, changelog and intended channel separately.
This job cannot write to the repository or publish to a registry.


The same run exports an operator source bundle from an explicit Git file list.
Its Docker build includes the lockfile, the Rust server and the invitation page.
The Linux host test boots the extracted bundle. It verifies the binary version,
HTTPS, authenticated creation, private join, recovery and both proxy options.
The main artifact contains both archives, two checksum files and a shared
`source.json`. Check the SHA against the reviewed build before installation.
A checksum supplied alongside an archive cannot establish publisher identity.
There is no registry upload, signing operation or GitHub release in this workflow.
