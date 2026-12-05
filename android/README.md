# Android build

The Android application bundles the same reporting and React code as the desktop app. It uses an app-private Android SQLite archive, Android Keystore pairing, and a scheduled background job.

Build with Node 22, JDK 17, Gradle 8.11.1, and Android SDK platform 35 / build tools 35.0.0:

```sh
npm ci
npm ci --prefix android
node android/web/build.mjs
gradle -p android :app:assembleDebug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. It targets Android 12 or newer. The debug build is for device verification. Distribution builds require a persistent release signing key.

Pair with a dedicated mobile pairing code. The private archive starts empty. Background work needs to be enabled in Setup and Android can defer a periodic job while idle. Opening the app triggers catch-up. Briefing and Ask fall back to their factual implementation unless an Ollama-compatible runtime is available on the phone's loopback endpoint. The APK does not bundle a model.
