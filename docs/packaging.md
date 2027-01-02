# Build and packaging guide

English | [简体中文](packaging.zh-CN.md)

This guide covers local packaging, macOS signing and notarization, and three-platform builds with GitHub Actions.

## Local builds

Install Node.js 22.12 or later on the target operating system. From the project root, run:

```bash
npm ci
npm run package
```

You can instead use a platform-specific command:

```bash
npm run package:macos
npm run package:linux
npm run package:windows
```

Run each command on its target operating system. The target architecture matches the running Node.js architecture.
The command runs type checks and builds the app, then creates a new directory under `release/`
without overwriting previous builds. The final `Packaged application` message gives the output directory.

* The macOS output contains `Colima Desktop.app`. Release builds are Developer ID signed and notarized. A local build without signing credentials has only an ad hoc signature and is not suitable for direct distribution
* The Linux output contains the `colima-desktop` executable, PNG icon, and desktop entry
* The Windows output contains an executable and ICO icon, but is unsigned. When Visual Studio is installed, packaging copies its latest VC++ runtime DLLs beside the executable. GitHub Actions requires those DLLs. Colima installation uses WSL, and Docker API calls use a localhost bridge to the guest socket

The Linux desktop entry's `Exec` and `Icon` values are absolute paths from packaging time.
After downloading or moving the app, update both paths before copying
`io.github.micli.colimadesktop.desktop` to `~/.local/share/applications/`.

## Sign and notarize on macOS

Distribution outside the Mac App Store requires Developer ID Application signing and Apple notarization.
These steps require Apple Developer Program membership, network access, and an Xcode installation with `notarytool`.

### 1. Create and install a certificate

1. In Keychain Access, open Certificate Assistant and select Request a Certificate From a Certificate Authority.
2. Enter your email address and name, leave the CA email address empty, and save the request to disk.
3. In the [Apple Developer certificates page](https://developer.apple.com/account/resources/certificates/list),
   create a **Developer ID Application** certificate, upload the request, and download the certificate.
4. Open the downloaded `.cer` file to import it into the keychain on the Mac that created the request.

The certificate must be paired with the private key created with the request. Check available signing identities:

```bash
security find-identity -v -p codesigning
```

The output should contain `Developer ID Application: ... (TEAMID)`. An Apple Development certificate
is not a substitute. See [Apple's certificate signing request instructions](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/).

### 2. Create notarization credentials

Create an app-specific password in [Apple Account](https://account.apple.com/), then run the following
commands with your account and Team ID:

```bash
xcrun --find notarytool
xcrun --find stapler
xcrun notarytool store-credentials "colima-notary" \
  --apple-id "your-apple-id" \
  --team-id "TEAMID"
```

Enter the app-specific password when prompted, not your Apple Account password.
`colima-notary` is a local keychain profile name; you can choose another name.

### 3. Build, sign, and notarize

Use the full certificate name from the `security find-identity` output:

```bash
export COLIMA_MAC_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)"
export COLIMA_MAC_NOTARY_PROFILE="colima-notary"
npm run package:macos
```

Packaging signs and notarizes automatically. Both variables are required when signing is configured.
Certificate, credential, or notarization errors fail the command instead of producing an ad hoc build.
If both the certificate and the notary profile are in a non-default keychain, also set
`COLIMA_MAC_KEYCHAIN` to its path.

Clear the variables from the current terminal when you no longer need them:

```bash
unset COLIMA_MAC_SIGN_IDENTITY COLIMA_MAC_NOTARY_PROFILE COLIMA_MAC_KEYCHAIN
```

### 4. Verify and distribute

Replace `APP` with the application path in the build output:

```bash
APP="/path/to/build/Colima Desktop.app"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -dv --verbose=4 "$APP"
xcrun stapler validate "$APP"
spctl --assess --type execute --verbose=4 "$APP"
```

After confirming the signing identity, timestamp, and notarization ticket, package the app as a ZIP:

```bash
ditto -c -k --sequesterRsrc --keepParent "$APP" ColimaDesktop-macos.zip
```

Test downloading, extracting, dragging the app to Applications, and launching it on a target Mac.
Do not modify the `.app` after signing and notarization; rebuild, sign, and notarize it again after changes.

## Build all platforms with GitHub Actions

The all-platform command uses the [GitHub Actions workflow](../.github/workflows/package.yml) to build
on macOS, Linux, and Windows hosted runners, then downloads the archives.
macOS and Linux are built for arm64 and x64; Windows is built for x64.
Each runner builds its native architecture, which appears in the archive name.

Before running it:

1. Install and authenticate the [GitHub CLI](https://cli.github.com/) with permission to run Actions.
2. Enable Actions in the repository and ensure the packaging workflow exists on its default branch.
3. Commit and push your branch. The command stops if the working tree is dirty or the local and remote commits differ.

Then run:

```bash
npm run package:all
```

The command waits for the selected jobs and, if all succeed, downloads their output to `release/github-<run-id>/`.
macOS output is a DMG containing the app and an Applications shortcut, Windows output is a ZIP,
and Linux output is a `.tar.gz` file.
Published macOS apps and disk images are Developer ID signed and notarized. Build them with `npm run package:all -- --sign-macos`.
Without those credentials, the app has only an ad hoc signature and the disk image is unsigned and not notarized.
The Windows output is unsigned. The Windows archive includes the Visual Studio VC++ runtime DLLs used by the runner, so the app can start on a machine that does not have Visual Studio installed.
Update the Linux desktop entry paths after downloading or moving the app, as described in [Local builds](#local-builds).

To build only the Windows x64 app, choose **windows** for Platforms in the workflow UI, or run:

```bash
npm run package:windows:ci
```

That dispatches the same workflow with `platforms=windows` and downloads `ColimaDesktop-windows-x64.zip`. The workflow file must already be on the default branch, and the selected branch must be pushed.

### Sign and notarize the macOS release

1. In Keychain Access, export the Developer ID Application certificate and its private key together as a password-protected `.p12`.
   A `.cer` file alone does not include the private key needed for signing.
2. Add these repository secrets under Settings > Secrets and variables > Actions.

| Secret | Contents |
|--------|----------|
| `MACOS_CERTIFICATE` | Base64-encoded `.p12` containing the certificate and private key |
| `MACOS_CERTIFICATE_PASSWORD` | Password used to export the `.p12` |
| `MACOS_SIGNING_IDENTITY` | Full `Developer ID Application: ... (TEAMID)` name |
| `APPLE_ID` | Apple Developer account email address |
| `APPLE_TEAM_ID` | Apple Developer Team ID corresponding to the certificate |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple app-specific password |

On macOS, copy the base64 value to the clipboard and paste it into `MACOS_CERTIFICATE`:

```bash
base64 -i "/path/to/certificate.p12" | pbcopy
```

Base64 does not encrypt the private key. Do not commit the `.p12`, passwords, or keys to Git,
or expose them in logs or public locations. Allow only trusted branches and workflows to use these secrets.

After configuring the secrets, run:

```bash
npm run package:all -- --sign-macos
```

The macOS job imports the certificate into a temporary keychain, signs, notarizes, and staples both the app
and the DMG, then removes the keychain. Missing credentials, signing errors, or notarization errors fail the job.
Verify and test the downloaded app on a target system before distributing it.

## Troubleshooting

* Developer ID identity not found: check that the `.cer` is imported and its matching private key is in the same keychain
* Invalid notarization credentials: check the Apple account, Team ID, and app-specific password, then recreate the keychain profile
* Notarization failed: inspect the build output; use `xcrun notarytool history --keychain-profile "colima-notary"` to inspect submissions
* All-platform command cannot start: check the default-branch workflow, Actions permissions, GitHub CLI authentication, and pushed branch
* Linux desktop entry does not launch: check that `Exec` and `Icon` point to the current paths after downloading or moving the app

For more information, see [Apple's notarization workflow documentation](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow).
