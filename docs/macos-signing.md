# macOS signing and notarization

Release and nightly builds sign the desktop app and the macOS CLI binaries with a
Developer ID Application certificate and send them to Apple's notary service.
Gatekeeper then opens them without the "unidentified developer" block.

CI signs only when all five secrets below are set. Forks and repos without them
build ad-hoc signed, as before. A tagged release fails without them.

| Secret | What it holds |
|---|---|
| `APPLE_CERTIFICATE` | The Developer ID Application `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY` | App Store Connect API key ID |
| `APPLE_API_ISSUER` | App Store Connect issuer ID |
| `APPLE_API_PRIVATE_KEY` | Contents of `AuthKey_<KEYID>.p8` |

## Setup

Only the Account Holder of the Apple Developer team can create a Developer ID
certificate.

### 1. Make a certificate signing request

1. Open **Keychain Access**.
2. Menu: **Keychain Access > Certificate Assistant > Request a Certificate From a Certificate Authority**.
3. Enter your email and a common name (e.g. `Augustino LLC Developer ID`). Leave CA email empty.
4. Choose **Saved to disk**, then **Continue**. Save `CertificateSigningRequest.certSigningRequest`.

The private key now sits in your login keychain.

### 2. Create the Developer ID Application certificate

1. Go to [developer.apple.com/account/resources/certificates/add](https://developer.apple.com/account/resources/certificates/add).
2. Pick **Developer ID Application**, then **Continue**.
3. Profile type: **G2 Sub-CA (Xcode 11.4.1 or later)**.
4. Upload the `.certSigningRequest` file, then **Continue** and **Download**.
5. Double-click the downloaded `developerID_application.cer` to add it to the login keychain.

### 3. Export it as .p12

1. In Keychain Access, open **login > My Certificates**.
2. Find **Developer ID Application: Augustino LLC (TEAMID)**. Expand it and check that a private key sits under it.
3. Right-click the certificate, **Export**, format **Personal Information Exchange (.p12)**.
4. Save it as `developer-id.p12` and set a strong password. Store the password in your password manager.

### 4. Create an App Store Connect API key for notarization

1. Go to [appstoreconnect.apple.com/access/integrations/api](https://appstoreconnect.apple.com/access/integrations/api).
2. The first time, click **Request Access** and accept the terms (Account Holder only).
3. Under **Team Keys**, click **+**. Name it `harness-kit notarization`, access **Developer**.
4. Click **Download API Key**. Apple lets you download it only once. Keep the name `AuthKey_<KEYID>.p8`.
5. Note the **Issuer ID** shown above the key list.

### 5. Store the secrets

From the repo root:

```bash
scripts/set-apple-signing-secrets.sh ~/Downloads/developer-id.p12 ~/Downloads/AuthKey_XXXXXXXXXX.p8
```

It asks for the `.p12` password (hidden) and the issuer ID, checks that the
`.p12` opens and holds a Developer ID Application identity, and pipes each value
into `gh secret set`. No value is echoed or written anywhere.

Then put both files in your password manager and delete them from disk.

### 6. Prove it

```bash
gh workflow run release.yml --ref <branch> --field version=0.0.0-dryrun
```

The dry run publishes nothing. Its macOS jobs show the `codesign` and `spctl`
checks and the notary verdict.

Start the run only after the secrets script has finished. GitHub reads
repository secrets when a run is queued, so an earlier run builds ad-hoc signed
and still passes. Look for `Signing as:` in the macOS job logs.

## Renewal

The certificate in use, "Developer ID Application: Augustino LLC", expires
2028-01-12 (the portal shows each certificate's date). Repeat steps 1 to 3 and 5
a month before it expires. Code signed before expiry keeps working, since CI timestamps every
signature. The API key does not expire; revoke and replace it if it leaks.
