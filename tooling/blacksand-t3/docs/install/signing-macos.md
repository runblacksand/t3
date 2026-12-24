# Code signing and Keychain prompts

> **Applies to:** macOS, every role. Linux needs no signing, because its keyrings
> don't tie access to an app's signature.

T3 Code (blacksand) keeps its encryption key in your Keychain, as the item "blacksand-t3 Safe
Storage". macOS lets the app read it without asking only when both of these match
what you approved:

- **The app's code requirement.** This stays the same for any build signed with the
  same certificate.
- **Its partition.** For an Apple-issued certificate, this is your team ID, which
  stays the same across builds. For any other certificate, it's the build's exact
  hash, so macOS asks again after every update.

An Apple Development certificate satisfies both. It's free with any Apple Account, and
making one needs Xcode. Without one, blacksand-t3 signs with a certificate of its own and
[keeps the item where macOS doesn't check the second](#without-an-apple-certificate). You
don't need an Apple certificate for updates without prompts. Signing never contacts
Apple, because it requests no timestamp.

## Set it up

`install.sh` sets up a certificate on its own: your Apple Development certificate if
your login keychain has one, and otherwise a [self-signed one](#without-an-apple-certificate).
It stays on this Mac. To switch from the self-signed one:

1. In Xcode, open **Settings → Accounts** and add your Apple Account. Select
   "(Personal Team)", then choose **Manage Certificates → + → Apple Development**.
2. Run `blacksand t3 signing adopt`. It exports the certificate, which macOS asks you
   to allow, and adds Apple's intermediate certificate. It installs both into
   `state/signing.keychain-db`. That keychain is separate from your login keychain.
   Its random password is in `state/signing.keychain-pass` (mode 600).
3. If macOS asks for the item after the first build signed with it, click **Always
   Allow**, once for the app and once for its helper.

## Share it with your other Macs (optional)

1Password can carry one certificate to all your Macs, so only one of them needs Xcode.
It needs the 1Password app, with **Settings → Developer → Integrate with 1Password CLI**
on. Name the vault to use; its name depends on your account, for example `Personal` or
`Private`.

```sh
blacksand t3 signing adopt --vault Personal                        # the Mac that has the certificate
BLACKSAND_T3_VAULT=Personal tooling/blacksand-t3/install.sh        # a new Mac
blacksand t3 signing import --vault Personal                       # a Mac that's already set up
```

`adopt` stores it as the item "Blacksand T3 code signing" and replaces any existing one.
With `BLACKSAND_T3_VAULT` set, `install.sh` imports that item if the vault has it, and
otherwise shares the certificate it sets up. Without a vault, nothing here calls 1Password.

This is for convenience. Each Mac signs with the copy in its own `state/` folder, so
1Password doesn't guard that copy.

## What 1Password holds

The item is one file, `blacksand-signing.json`: the certificate and its key as a
PKCS#12 file, with the passphrase it was exported with. `security import` refuses a
PKCS#12 file without a passphrase, so `adopt` and `init` generate a random one for
each bundle. 1Password is what protects the key there. The passphrase reaches `openssl`
through its environment and `security` through its standard input, never a command
line.

An item stored by an earlier version holds the PKCS#12 file alone. `signing import`
refuses it until you set `BLACKSAND_T3_SIGNING_PASSPHRASE` to the passphrase it was
made with. Then it installs the identity and stores the item again as a bundle with
that passphrase, so you need the variable once. `signing adopt` replaces the item
with a new bundle instead.

## Renewal

The certificate expires after a year. Renew it in Xcode and run `signing adopt`
again. If you share it, add `--vault Personal`, then run
`blacksand t3 signing import --vault Personal` on every other Mac, in the account that
installed blacksand-t3 there. Adopting on one
Mac doesn't update another Mac's keychain. `blacksand t3 signing status` shows the
identity and its hash on each Mac.

## Without an Apple certificate

`signing init` creates a self-signed certificate. macOS isn't told to trust it, because
signing and Keychain only need it to be the same one each time.

The first install then makes a keychain just for the app's item,
`~/.blacksand/t3/state/safe-storage.keychain-db`, and adds it to your keychain list. macOS
checks only the certificate there, not the exact build, so updates don't ask. Its random
password is beside it in `safe-storage.keychain-pass` (mode 600), and the app unlocks it at
each start.

- **What it protects.** Another app that asks for the item is refused. A program running as
  you that reads that password can get the item through macOS's `security` command, so this
  doesn't stop malware in your account. The login keychain asks you first.
- **An install that already had the item** in the login keychain keeps it there, because it
  encrypts your saved connections. `blacksand t3 status` then says `(self-signed: Keychain
  prompts after each update)`. An Apple Development certificate stops those prompts.
- **If you change certificates,** the next update stores the same item for the new one.
