package io.github.bishop_v.wayline.ui

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.DeviceSignIn
import io.github.bishop_v.wayline.core.ListSyncState
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** How the lists keep in step with an account on this phone. */
enum class ListSyncMode { OFF, SERVER, PRIVATE }

/**
 * Keeps this phone's sign-in and the account's sync key in the Android Keystore: they're encrypted with a key that
 * never leaves the phone's secure hardware, so a copy of the app's files can't use them. The sync state (where the
 * last sync got to) sits beside the lists, as private to the app as they are.
 */
class DeviceAccountStore(context: Context) {
    private val prefs = context.getSharedPreferences("wayline_account", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    private data class Secrets(val token: String, val accountId: Long, val username: String? = null, val syncKey: String? = null) {
        fun encode() = buildJsonObject {
            put("token", token)
            put("accountId", accountId)
            username?.let { put("username", it) }
            syncKey?.let { put("syncKey", it) }
        }.toString()

        companion object {
            fun decode(text: String): Secrets? {
                val obj = Json.parseToJsonElement(text) as? JsonObject ?: return null
                fun string(key: String) = (obj[key] as? JsonPrimitive)?.contentOrNull
                return Secrets(
                    token = string("token") ?: return null,
                    accountId = (obj["accountId"] as? JsonPrimitive)?.longOrNull ?: return null,
                    username = string("username"),
                    syncKey = string("syncKey"),
                )
            }
        }
    }

    private fun keystoreKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun read(): Secrets? {
        val stored = prefs.getString(SECRETS, null) ?: return null
        return runCatching {
            val bytes = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            Secrets.decode(String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8))
        }.getOrNull()
    }

    private fun write(secrets: Secrets?) {
        if (secrets == null) {
            prefs.edit().remove(SECRETS).apply()
            return
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey())
        val sealed = cipher.iv + cipher.doFinal(secrets.encode().toByteArray(Charsets.UTF_8))
        prefs.edit().putString(SECRETS, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
    }

    fun signIn(): DeviceSignIn? = read()?.let { DeviceSignIn(it.token, it.accountId, it.username) }

    fun saveSignIn(signIn: DeviceSignIn) = write(Secrets(signIn.token, signIn.accountId, signIn.username))

    fun syncKey(): String? = read()?.syncKey

    fun saveSyncKey(key: String?) {
        val secrets = read() ?: return
        write(secrets.copy(syncKey = key))
    }

    fun syncState(accountId: Long): ListSyncState? =
        prefs.getString("sync-state:$accountId", null)?.let { runCatching { json.decodeFromString(ListSyncState.serializer(), it) }.getOrNull() }

    fun saveSyncState(accountId: Long, state: ListSyncState) {
        prefs.edit().putString("sync-state:$accountId", json.encodeToString(ListSyncState.serializer(), state)).apply()
    }

    /** Forgets the sign-in, the key and where sync got to. The lists stay on the phone. */
    fun forget() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val ALIAS = "wayline_account"
        const val SECRETS = "secrets"
    }
}

/** The account part of Account and settings: sign in to sync saved lists, or who's signed in and what that means. */
@Composable
fun AccountSyncSection(
    signedIn: DeviceSignIn?,
    mode: ListSyncMode,
    busy: Boolean,
    error: String?,
    onSignIn: (String, String) -> Unit,
    onSignOut: () -> Unit,
) {
    var signingIn by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Spacer(Modifier.height(12.dp))
        Text("Wayline account", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (signedIn == null) {
            Text(
                "Your saved lists stay on this phone. Sign in to keep them in step with your other devices.",
                style = MaterialTheme.typography.bodyMedium,
            )
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = { signingIn = true }, enabled = !busy) { Text("Sign in") }
        } else {
            Text("Signed in" + (signedIn.username?.let { " as $it" } ?: ""), style = MaterialTheme.typography.bodyMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                syncNote(mode),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            OutlinedButton(onClick = onSignOut, enabled = !busy) { Text("Sign out") }
        }
        error?.let {
            Spacer(Modifier.height(6.dp))
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        Spacer(Modifier.height(12.dp))
    }
    if (signingIn) {
        SignInDialog(onDismiss = { signingIn = false }, onSignIn = { name, password -> signingIn = false; onSignIn(name, password) })
    }
}

/** What syncing means for the lists, in the web app's words. */
fun syncNote(mode: ListSyncMode) = when (mode) {
    ListSyncMode.SERVER ->
        "Your saved lists sync to your other signed-in devices through this server. Whoever runs this Wayline server could read your synced lists."
    ListSyncMode.PRIVATE ->
        "Private sync is on for your account, so your lists don't sync on this phone yet. They stay on this phone."
    ListSyncMode.OFF -> "Your lists aren't syncing right now. They stay on this phone."
}

@Composable
private fun SignInDialog(onDismiss: () -> Unit, onSignIn: (String, String) -> Unit) {
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Sign in") },
        text = {
            Column {
                OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Username") }, singleLine = true)
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("Password") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onSignIn(name.trim(), password) }, enabled = name.isNotBlank() && password.isNotEmpty()) { Text("Sign in") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}
