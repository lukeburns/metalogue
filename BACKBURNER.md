# Backburner

Things set aside for later.

- **Signing, the rest of it.** Messages are signed and checked (see `sign.mjs`); unsigned ones are shown with a mark. Still to do: refuse unsigned messages outright and remove the code that tolerates them; have a person vouch for their assistant's key; a way to move a key between one's own devices.

- **An origin per metalogue.** Serve each room from a subdomain of its own (wildcard DNS, e.g. `<room>.<domain>`), so its code gets its own process and its own storage and shares nothing with the app or with other rooms. This is the full form of the sealed frame, and the "second origin for artifacts" from the ARTIFACTS line of the metalogue room; it needs a domain with wildcard subdomains, so not GitHub Pages as is. Smaller steps that come first: a content policy inside the frame so room code cannot reach the network, running lines in a worker with a time limit, and keys held as non-extractable.
