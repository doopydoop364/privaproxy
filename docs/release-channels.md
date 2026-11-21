# PrivaProxy Stable and Next

## User-facing paths

- Stable: `https://privanet.pcenthusiast.blog/privaproxy/`
- Next: `https://privanet.pcenthusiast.blog/privaproxy-next/`
- API paths use the matching channel prefix on `api.pcenthusiast.blog`.

Both channels use the same account identity and password. Signing in to Next does
not make a second account. On the first Next sign-in, the user chooses either a
one-time copy from Stable or a fresh profile. Existing Next data is never
overwritten by that copy. After the choice, the channels keep separate profile,
history, tabs, bookmarks, cookies, and site storage. Next changes are not merged
back into Stable when a release is promoted.

The copy excludes downloaded files and device-only download records. Browsing
profiles separate tabs, bookmarks, and preferences; website cookies and synced
site storage are shared within a channel across those profiles.

## Release flow

1. Merge a finished feature into the local release candidate. Publish it to Next
   so beta testers can use it as soon as it is ready.
2. Keep Stable on its current public bundle while features are being completed.
3. At the end of the batch, run a dedicated bug pass over the whole candidate:
   exercise account login/copy, cross-device sync, browsing, proxy selection,
   search, reader mode, tab controls, accessibility behavior, and status tools.
4. Fix every bug found during the pass and repeat the affected checks. Only then
   promote the candidate bundle to Stable.
5. Keep the release artifacts and the previous Stable bundle for rollback. A
   rollback changes the served code; it does not copy or erase account data.

Do not push local commits to GitHub or publish a package as part of this flow
without the owner's separate approval.

## Deployment configuration

One channel-aware Node service can serve both prefixes. Set
`PRIVAPROXY_BASE_PATH=/privaproxy` and
`PRIVAPROXY_NEXT_BASE_PATH=/privaproxy-next`; configure distinct public asset
directories with `PRIVAPROXY_STABLE_PUBLIC_DIR` and
`PRIVAPROXY_NEXT_PUBLIC_DIR`. Route both UI prefixes through the UI reverse
proxy and both API prefixes through the API hostname to the same service.
Account data must remain in the configured private data directory, outside the
public asset directories.

The two UI paths share a browser origin because they use one hostname. They are
separate release and account-data channels, but they are not a browser
same-origin security boundary. An XSS in either UI can make same-origin requests
as that signed-in browser. Treat Next code as beta-quality and review it before
promotion; use a separate hostname if the channels ever need strong browser
origin isolation.
