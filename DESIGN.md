# Design

## Open question

Should close-blocked feedback stay status-only or include a recovery action once the host can distinguish unsafe-to-preserve content, actual unsaved state, and timeout? The shell currently receives only `{guestId}`; keep the status-only message until a reason is available.
