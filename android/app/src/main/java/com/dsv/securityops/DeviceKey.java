package com.dsv.securityops;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

final class DeviceKey {
    private static final String ALIAS = "dsv.form.feed";
    private final Context context;

    DeviceKey(Context context) {
        this.context = context;
    }

    private SecretKey loadKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    void set(String token) throws Exception {
        var prefs = context.getSharedPreferences("secure-pairing", Context.MODE_PRIVATE);
        if (token == null) {
            prefs.edit().remove("encrypted").apply();
            return;
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, loadKey());
        byte[] encoded = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
        prefs.edit().putString("encrypted", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" +
            Base64.encodeToString(encoded, Base64.NO_WRAP)).apply();
    }

    String get() throws Exception {
        String encrypted = context.getSharedPreferences("secure-pairing", Context.MODE_PRIVATE).getString("encrypted", null);
        if (encrypted == null) return null;
        String[] parts = encrypted.split(":", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, loadKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    boolean available() {
        try { loadKey(); return true; } catch (Exception error) { return false; }
    }
}
