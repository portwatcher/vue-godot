# In-app updates

[`@vue-godot/updater`](../packages/updater/README.md) replaces the scripts and assets of an
installed app with a signed pack. This page shows how to set up the app and the release job. The
functions are in the README of the package.

`apps/android-demo` has an **Update** screen, and its proof updates an exported APK on an emulator.

## The app

1. Copy the add-on and make it the first autoload, as in the README.
2. Before each export write `vue_godot_update.json` next to `project.godot`:

   ```json
   {
     "app": "org.example.app",
     "version": 42,
     "name": "1.4.0",
     "nativeId": "9f2c…",
     "publicKeys": ["-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n"]
   }
   ```

   | Field        | Meaning                                                                         |
   | ------------ | ------------------------------------------------------------------------------- |
   | `app`        | Name of the app, for example the package name. A pack of another app is refused |
   | `version`    | Whole number that grows with every release, for example the version code        |
   | `name`       | Text for people                                                                 |
   | `nativeId`   | Names the native part; see below                                                |
   | `publicKeys` | One or more public keys. RSA or EC, as PEM text `BEGIN PUBLIC KEY`              |

3. Name the file in the include filter of the export preset, next to your scripts:
   `dist/*.js,dist/**/*.js,dist/*.qbc,dist/**/*.qbc,vue_godot_update.json`.
4. Call `updater.confirm()` at every start, when the first screen works.

Without a valid file updates are off, and `accepts()` says `other-native`.

A certificate is not a public key: `openssl x509 -in cert.pem -pubkey -noout` prints the key.

### nativeId

A pack may run only with the native part that it was tested with. Make `nativeId` a hash over
everything that a pack cannot replace: the Godot version, the runtime and the add-ons with native
code, your own native sources, `project.godot`, the export preset, **and
`addons/vuegodot_updater`**. Files that you leave out of the pack with `--exclude` belong to it
too. Hash the inputs and not the built libraries, because a second build can give other bytes.
When you are not sure, change it: then users get the full app.

## The release job

1. Export the app as always.
2. `npx vue-godot-update pack app.apk --out release` makes the pack and the manifest.
3. Sign `release/manifest.signed` where the private key is, and check the result:

   ```sh
   openssl dgst -sha256 -sign private.pem -out release/manifest.sig release/manifest.signed
   npx vue-godot-update verify release --key public.pem
   ```

4. Upload `pack.zip`, and tell the app its address, the **exact text** of `manifest.json`, and
   `manifest.sig` in base64. The text may not be formatted again: the signature is over its bytes.

The signature is over the line `vue-godot-update 1`, a line feed and the manifest, with SHA-256;
RSA keys use PKCS#1 v1.5, EC keys ECDSA in DER form.

To change the key, first release a full app whose `vue_godot_update.json` has both
keys. The keys of the **installed app** count, not those in a pack.

## Rules for the app

- Ask before a download, and do not restart during a call or a recording.
- A pack is code. HTTPS protects the way, the signature the content: keep the private key out of
  the server that serves the packs.
- `localStorage` and secure storage stay. A new version must read the data of the old one, and the
  old one must still work when the app goes back to it.

## Why a ZIP

Godot mounts `.pck` and `.zip` files. A `.pck` is not compressed. Measured with 66 script files
of 9.7 MB together, Godot 4.8, middle of the runs:

|                             | Size   | SHA-256 | Mount | Read all files | Sum         |
| --------------------------- | ------ | ------- | ----- | -------------- | ----------- |
| Mac, `.pck`                 | 9.7 MB | 34 ms   | 1 ms  | 11 ms          | about 46 ms |
| Mac, `.zip`                 | 2.1 MB | 8 ms    | 1 ms  | 36 ms          | about 45 ms |
| Android 16 emulator, `.pck` | 9.7 MB | 55 ms   | 1 ms  | 11 ms          | 70 ms       |
| Android 16 emulator, `.zip` | 2.1 MB | 13 ms   | 1 ms  | 50 ms          | 63 ms       |

The start takes the same time, and the download is a fifth of the size. The check of an RSA or EC
signature takes 0.2 to 4 ms.
