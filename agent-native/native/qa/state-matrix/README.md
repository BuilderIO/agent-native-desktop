# Native state-matrix capture

This instrument captures already prepared native window states without activating
or launching applications. The operator owns state preparation, QA data cleanup,
and the selected candidate instance. Do not select a peer's candidate instance.
Keep captures outside the source checkout; they can contain private account data.

Build the helper with `swiftc snapshot.swift -o /path/to/snapshot`. This does not
sign or install an app or request permissions. Missing AX permissions fail without
prompting. Run tests with `python3 -I -B test_matrix.py`.

Initialize a new run with the complete shipped-state queue (plain `- state-slug`
bullets), an opaque label for the same account on both sides, and its date range:

```sh
python3 -I -B matrix.py init --run /path/to/new-run --queue /path/to/QUEUE.md \
  --account same-account-label --date-range same-range-label
```

Prepare one state in the running reference and candidate, then capture each side.
Select the precise PID, bundle identifier and on-screen window ID through the
authorized native observation interface. No target is auto-discovered or adopted.
Hover coordinates are absolute screen points inside that window. Repeat `--hover`
for each relevant control; the helper refuses occluded targets, restores the cursor
and never clicks or raises a window.

```sh
python3 -I -B matrix.py capture --run /path/to/new-run --queue /path/to/QUEUE.md \
  --state notice --side original --helper /path/to/snapshot \
  --pid 123 --window 456 --bundle-id com.example.reference --hover 100,150
```

Repeat with `--side ours` and the owned candidate's identifiers, then every queue
state. Capture the two sides within five minutes at identical window sizes. The
full matrix may take longer; each side's capture interval is bounded to 30 seconds.
Incomplete attempts remain diagnostic folders and cannot be overwritten. Start a
new run rather than modifying failed evidence. Every frame stores the image, AX
controls, bounds, actual hover position, app version and capture interval. Hashes
bind each image and AX file to the run's nonce, account label and date range.

```sh
python3 -I -B matrix.py verify --run /path/to/new-run --queue /path/to/QUEUE.md
```

Exit 0 means **capture completeness only**. Missing states, original/ours frames,
AX snapshots, roles, names, hover frames, build bindings or same-run metadata fail.
A changed queue, stale pair, mismatched window size or changed file also fails.
An empty observed accessible name is recorded rather than invented. Consumers
must compare it against source-backed expectations.

Completeness does not establish visual similarity, native click behavior, correct
state preparation or authenticity of manually supplied evidence. Independent
images-only review, the visual gate and native flow receipts remain separate.
Synthetic test matrices are instrument calibration and never real-app acceptance.
