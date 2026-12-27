package com.eitaashell.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Hardened AndroidKeyStore AES-256-GCM store.
 * Mitigates Phase 0 Audit W3 by explicitly setting `.setKeySize(256)` and binding AAD.
 */
final class SecureStore {
    private static final String KEY_ALIAS = "eitaa_shell_store_v1";
    private static final String PREFS_NAME = "eitaa_shell_secure";
    private static final byte[] AAD = "eitaa-shell-store:v1".getBytes(StandardCharsets.UTF_8);

    private final SharedPreferences prefs;
    private final SecretKey key;

    SecureStore(Context context) throws Exception {
        prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            gen.init(
                new KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
                )
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            );
            gen.generateKey();
        }
        key = (SecretKey) ks.getKey(KEY_ALIAS, null);
    }

    synchronized JSONObject read() throws Exception {
        String encoded = prefs.getString("data", null);
        if (encoded == null) return new JSONObject();
        byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
        if (bytes.length < 28) throw new IllegalStateException("Stored settings are damaged.");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Arrays.copyOf(bytes, 12)));
        cipher.updateAAD(AAD);
        byte[] plain = cipher.doFinal(bytes, 12, bytes.length - 12);
        return new JSONObject(new String(plain, StandardCharsets.UTF_8));
    }

    synchronized void write(JSONObject data) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key);
        cipher.updateAAD(AAD);
        byte[] encrypted = cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        byte[] out = new byte[12 + encrypted.length];
        System.arraycopy(iv, 0, out, 0, 12);
        System.arraycopy(encrypted, 0, out, 12, encrypted.length);
        if (!prefs.edit().putString("data", Base64.encodeToString(out, Base64.NO_WRAP)).commit()) {
            throw new IllegalStateException("Could not persist protected settings.");
        }
    }
}
