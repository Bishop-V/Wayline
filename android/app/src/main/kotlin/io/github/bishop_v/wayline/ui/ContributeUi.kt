package io.github.bishop_v.wayline.ui

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddLocationAlt
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.RateReview
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.bishop_v.wayline.core.LoadedOsmElement
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.MissingPlaceCategory
import io.github.bishop_v.wayline.core.NearbyOsmFeature
import io.github.bishop_v.wayline.core.OsmChangeBuilder
import io.github.bishop_v.wayline.core.OsmEditRules
import io.github.bishop_v.wayline.core.OsmSession
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.PlaceEditDraft
import io.github.bishop_v.wayline.core.PlaceQuestion
import io.github.bishop_v.wayline.core.PlaceQuestionChoice
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Serializable
data class PendingOsmAuth(val state: String, val verifier: String, val server: String)

/**
 * Keeps the OpenStreetMap OAuth token and pending PKCE state encrypted in the Android Keystore.
 * Answered question IDs and the test-server toggle are kept in app-private preferences.
 */
class OsmSessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("wayline_osm_contribute", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    private fun keystoreKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, keystoreKey())
        val ct = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + ct, Base64.NO_WRAP)
    }

    private fun decrypt(encoded: String?): String? {
        if (encoded == null) return null
        return runCatching {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
        }.getOrNull()
    }

    fun loadSession(): OsmSession? = decrypt(prefs.getString(KEY_SESSION, null))?.let {
        runCatching { json.decodeFromString<OsmSession>(it) }.getOrNull()
    }

    fun saveSession(session: OsmSession?) {
        prefs.edit().apply {
            if (session == null) remove(KEY_SESSION)
            else putString(KEY_SESSION, encrypt(json.encodeToString(session)))
        }.apply()
    }

    fun loadPendingAuth(): PendingOsmAuth? = decrypt(prefs.getString(KEY_PENDING, null))?.let {
        runCatching { json.decodeFromString<PendingOsmAuth>(it) }.getOrNull()
    }

    fun savePendingAuth(pending: PendingOsmAuth?) {
        prefs.edit().apply {
            if (pending == null) remove(KEY_PENDING)
            else putString(KEY_PENDING, encrypt(json.encodeToString(pending)))
        }.apply()
    }

    fun loadUseTestServer(): Boolean = prefs.getBoolean(KEY_TEST_SERVER, false)

    fun saveUseTestServer(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_TEST_SERVER, enabled).apply()
    }

    fun loadHandledOsmIds(): Set<String> = prefs.getStringSet(KEY_HANDLED, emptySet())?.toSet().orEmpty()

    fun markHandled(osmId: String) {
        val next = (loadHandledOsmIds() + osmId).toList().takeLast(2000).toSet()
        prefs.edit().putStringSet(KEY_HANDLED, next).apply()
    }

    private companion object {
        const val KEY_ALIAS = "wayline_osm_session_key"
        const val KEY_SESSION = "session"
        const val KEY_PENDING = "pending"
        const val KEY_TEST_SERVER = "use_test_server"
        const val KEY_HANDLED = "handled_osm_ids"
    }
}

/** Content for the Contribute tab inside the draggable home sheet. */
@Composable
fun ContributeTabContent(
    session: OsmSession?,
    useTestServer: Boolean,
    loginAvailable: Boolean,
    busy: Boolean,
    nearbyQuestions: List<Pair<Place, PlaceQuestion>>,
    expanded: Boolean,
    onSignIn: () -> Unit,
    onSignOut: () -> Unit,
    onToggleTestServer: (Boolean) -> Unit,
    onAddPlace: () -> Unit,
    onLeaveNote: () -> Unit,
    onAnswerChoice: (Place, PlaceQuestion, PlaceQuestionChoice) -> Unit,
    onDismissQuestion: (PlaceQuestion) -> Unit,
    onOpenPlace: (Place) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("Contribute", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                if (useTestServer) {
                    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.errorContainer) {
                        Text(
                            "Test server",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }
        if (!expanded) return@LazyColumn
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                Button(onClick = onAddPlace, shape = CircleShape, modifier = Modifier.weight(1f)) {
                    Icon(Icons.Filled.AddLocationAlt, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Add place", maxLines = 1)
                }
                FilledTonalButton(onClick = onLeaveNote, shape = CircleShape, modifier = Modifier.weight(1f)) {
                    Icon(Icons.Filled.RateReview, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Leave note", maxLines = 1)
                }
            }
        }
        item {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (session != null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(
                                "Signed in to OpenStreetMap as ${session.userName}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = onSignOut, enabled = !busy) { Text("Sign out") }
                        }
                    } else {
                        Text(
                            "Sign in with OpenStreetMap to save edits directly, or leave a public note without signing in.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (loginAvailable) {
                            OutlinedButton(onClick = onSignIn, enabled = !busy, shape = CircleShape) {
                                Text("Sign in with OpenStreetMap")
                            }
                        } else {
                            Text(
                                "OpenStreetMap sign-in is not configured for this server.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.weight(1f)) {
                            Text("Use OpenStreetMap test server", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
                            Text(
                                "Edits go to master.apis.dev.openstreetmap.org",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Switch(checked = useTestServer, onCheckedChange = onToggleTestServer, enabled = !busy)
                    }
                }
            }
        }
        if (nearbyQuestions.isNotEmpty()) {
            item {
                Text(
                    "Quick questions nearby",
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            items(nearbyQuestions, key = { it.second.osmId }) { (place, question) ->
                PlaceQuestionCard(
                    question = question,
                    signedIn = session != null,
                    busy = busy,
                    subtitle = place.subtitle.takeIf { it.isNotBlank() },
                    onHeaderClick = { onOpenPlace(place) },
                    onChoose = { choice -> onAnswerChoice(place, question, choice) },
                    onDismiss = { onDismissQuestion(question) },
                )
            }
        } else {
            item {
                Text(
                    "Open a place or pan the map to find places that need opening hours or accessibility details.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** One quiet question about a place, with inline confirmation before saving or sending a note. */
@Composable
fun PlaceQuestionCard(
    question: PlaceQuestion,
    signedIn: Boolean,
    busy: Boolean,
    subtitle: String? = null,
    onHeaderClick: (() -> Unit)? = null,
    onChoose: (PlaceQuestionChoice) -> Unit,
    onDismiss: () -> Unit,
) {
    var pendingChoice by remember(question.osmId) { mutableStateOf<PlaceQuestionChoice?>(null) }
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                Column(
                    Modifier
                        .weight(1f)
                        .let { if (onHeaderClick != null) it.clickable(onClick = onHeaderClick) else it },
                ) {
                    Text(question.prompt, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    if (!subtitle.isNullOrBlank()) {
                        Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                IconButton(onClick = onDismiss, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Filled.Close, contentDescription = "Don't ask about this place again", modifier = Modifier.size(18.dp))
                }
            }
            val confirm = pendingChoice
            if (confirm != null) {
                val savesDirect = signedIn && confirm.tagChanges.isNotEmpty()
                Text(
                    if (savesDirect) "Save this answer straight to OpenStreetMap?" else "Leave a public note so local mappers can update OpenStreetMap?",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { pendingChoice = null; onChoose(confirm) },
                        enabled = !busy,
                        shape = CircleShape,
                    ) { Text(if (savesDirect) "Save" else "Send note") }
                    TextButton(onClick = { pendingChoice = null }) { Text("Cancel") }
                }
            } else {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    question.choices.forEach { choice ->
                        FilledTonalButton(
                            onClick = {
                                if (choice.opensHoursEditor) onChoose(choice)
                                else pendingChoice = choice
                            },
                            enabled = !busy,
                            shape = CircleShape,
                        ) { Text(choice.label) }
                    }
                }
            }
        }
    }
}

/** Modal sheet for Suggest an edit (when signed in) or leaving a public note. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SuggestEditSheet(
    place: Place,
    session: OsmSession?,
    loaded: LoadedOsmElement?,
    loading: Boolean,
    saving: Boolean,
    error: String?,
    loginAvailable: Boolean,
    initialNoteText: String,
    useTestServer: Boolean,
    onSignIn: () -> Unit,
    onSaveEdit: (PlaceEditDraft) -> Unit,
    onSendNote: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var noteMode by remember(place.id, session) { mutableStateOf(session == null) }
    var draft by remember(place.id, loaded?.version) {
        mutableStateOf(
            loaded?.let { OsmEditRules.draftFromTags(it.tags) } ?: PlaceEditDraft(
                name = place.name,
                openingHours = place.openingHours.orEmpty(),
                phone = place.phone.orEmpty(),
                website = place.website.orEmpty(),
                wheelchair = place.wheelchair.orEmpty(),
            ),
        )
    }
    var noteBody by remember(place.id, initialNoteText) { mutableStateOf(initialNoteText) }
    var urlError by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    if (noteMode) "Leave a public note" else "Suggest an edit",
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.weight(1f),
                )
                if (useTestServer) {
                    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.errorContainer) {
                        Text(
                            "Test server",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
            Text(place.name, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (error != null) {
                Text(error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            if (session == null && loginAvailable) {
                OutlinedButton(onClick = onSignIn, shape = CircleShape) {
                    Text("Sign in with OpenStreetMap to edit directly")
                }
            }
            if (noteMode) {
                OutlinedTextField(
                    value = noteBody,
                    onValueChange = { noteBody = it },
                    label = { Text("What needs fixing?") },
                    placeholder = { Text("For example: Opening hours changed to 9–5") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    "Notes are public on OpenStreetMap so local mappers can update the map.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { onSendNote(noteBody) },
                        enabled = !saving && noteBody.trim().isNotEmpty(),
                        shape = CircleShape,
                    ) {
                        if (saving) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Text("Send note")
                    }
                    if (session != null) {
                        TextButton(onClick = { noteMode = false }) { Text("Edit directly") }
                    }
                }
            } else if (loading) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Text("Loading current OpenStreetMap details…", style = MaterialTheme.typography.bodySmall)
                }
            } else {
                val baseTags = loaded?.tags.orEmpty()
                OutlinedTextField(value = draft.name, onValueChange = { draft = draft.copy(name = it) }, label = { Text("Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = draft.altName, onValueChange = { draft = draft.copy(altName = it) }, label = { Text("Also known as") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = draft.openingHours,
                    onValueChange = { draft = draft.copy(openingHours = it) },
                    label = { Text("Opening hours") },
                    placeholder = { Text("Mo-Fr 09:00-17:00") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(value = draft.phone, onValueChange = { draft = draft.copy(phone = it) }, label = { Text("Phone") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(
                    value = draft.website,
                    onValueChange = { draft = draft.copy(website = it); urlError = null },
                    label = { Text("Website") },
                    placeholder = { Text("https://example.org") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (OsmEditRules.isFoodOrDrink(baseTags) || baseTags.containsKey("website:menu")) {
                    OutlinedTextField(
                        value = draft.menuUrl,
                        onValueChange = { draft = draft.copy(menuUrl = it); urlError = null },
                        label = { Text("Menu link") },
                        placeholder = { Text("https://example.org/menu") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                TriStateChips(
                    label = "Step-free entry",
                    value = draft.wheelchair,
                    options = listOf("" to "Not sure", "yes" to "Yes", "limited" to "Partly", "no" to "No"),
                    onSelect = { draft = draft.copy(wheelchair = it) },
                )
                if (OsmEditRules.isFoodOrDrink(baseTags)) {
                    TriStateChips("Outdoor seating", draft.outdoorSeating, listOf("" to "Not sure", "yes" to "Yes", "no" to "No")) {
                        draft = draft.copy(outdoorSeating = it)
                    }
                    TriStateChips("Wi-Fi", draft.internetAccess, listOf("" to "Not sure", "wlan" to "Yes", "no" to "No")) {
                        draft = draft.copy(internetAccess = it)
                    }
                    TriStateChips("Takeaway", draft.takeaway, listOf("" to "Not sure", "yes" to "Yes", "no" to "No")) {
                        draft = draft.copy(takeaway = it)
                    }
                }
                val changes = OsmEditRules.buildEditTagChanges(baseTags, draft)
                val diffs = OsmChangeBuilder.tagDifferences(baseTags, changes)
                if (diffs.isNotEmpty()) {
                    Surface(shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("Changes to upload", style = MaterialTheme.typography.labelLarge)
                            diffs.forEach { d ->
                                val from = d.from ?: "(empty)"
                                val to = d.to ?: "(removed)"
                                Text("${d.key}: $from → $to", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { draft = draft.copy(survey = !draft.survey) }) {
                    Checkbox(checked = draft.survey, onCheckedChange = { draft = draft.copy(survey = it) })
                    Text("I've been here and seen it myself", style = MaterialTheme.typography.bodySmall)
                }
                OutlinedTextField(
                    value = draft.comment,
                    onValueChange = { draft = draft.copy(comment = it) },
                    label = { Text("Describe your change (required)") },
                    placeholder = { Text("For example: Updated hours from the sign") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (urlError != null) {
                    Text(urlError!!, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = {
                            val webErr = OsmEditRules.validateWebsiteUrl(draft.website, "website")
                                ?: OsmEditRules.validateWebsiteUrl(draft.menuUrl, "menu")
                            if (webErr != null) {
                                urlError = webErr
                            } else {
                                onSaveEdit(draft)
                            }
                        },
                        enabled = !saving && diffs.isNotEmpty() && draft.comment.trim().isNotEmpty(),
                        shape = CircleShape,
                    ) {
                        if (saving) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Text("Save to OpenStreetMap")
                    }
                    TextButton(onClick = { noteMode = true }) { Text("Leave note") }
                }
            }
        }
    }
}

/** Fixed centre-of-map pin overlay for picking where a missing place is located. */
@Composable
fun AddPlacePinOverlay(
    zoom: Double,
    onUseSpot: () -> Unit,
    onCancel: () -> Unit,
) {
    val closeEnough = zoom >= 17.0
    Box(Modifier.fillMaxSize()) {
        Icon(
            Icons.Filled.AddLocationAlt,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.align(Alignment.Center).padding(bottom = 32.dp).size(42.dp),
        )
        Surface(
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
            shadowElevation = 8.dp,
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.windowInsetsPadding(WindowInsets.navigationBars).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Add a missing place", style = MaterialTheme.typography.titleMedium)
                Text(
                    if (closeEnough) "Move the map so the pin sits on the place." else "Zoom in closer (zoom 17) so the pin lands on the right spot.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = onUseSpot, enabled = closeEnough, shape = CircleShape) { Text("Use this spot") }
                    TextButton(onClick = onCancel) { Text("Cancel") }
                }
            }
        }
    }
}

/** Modal sheet for adding a missing place to OpenStreetMap (or sending a note when signed out). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AddMissingPlaceSheet(
    point: LonLat,
    session: OsmSession?,
    nearbyDuplicates: List<NearbyOsmFeature>,
    loadingDuplicates: Boolean,
    saving: Boolean,
    error: String?,
    useTestServer: Boolean,
    onOpenDuplicate: (NearbyOsmFeature) -> Unit,
    onCreatePlace: (category: MissingPlaceCategory, name: String, hours: String, phone: String, website: String, wheelchair: String, comment: String, survey: Boolean) -> Unit,
    onSendNote: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var categoryQuery by remember { mutableStateOf("") }
    var selectedCategory by remember { mutableStateOf<MissingPlaceCategory?>(null) }
    var name by remember { mutableStateOf("") }
    var hours by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var website by remember { mutableStateOf("") }
    var wheelchair by remember { mutableStateOf("") }
    var seenMyself by remember { mutableStateOf(false) }
    var comment by remember { mutableStateOf("") }
    var showTags by remember { mutableStateOf(false) }
    var noteFallback by remember { mutableStateOf(false) }
    var noteText by remember { mutableStateOf("") }

    val matchingCategories = remember(categoryQuery) { MissingPlaceCategory.search(categoryQuery) }

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surface) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.navigationBars)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Add a missing place", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                if (useTestServer) {
                    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.errorContainer) {
                        Text(
                            "Test server",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
            if (error != null) {
                Text(error, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            if (loadingDuplicates) {
                Text("Checking nearby places on OpenStreetMap…", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else if (nearbyDuplicates.isNotEmpty() && selectedCategory == null) {
                Surface(shape = RoundedCornerShape(10.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Already near this spot?", style = MaterialTheme.typography.labelLarge)
                        nearbyDuplicates.take(4).forEach { dup ->
                            Row(
                                modifier = Modifier.fillMaxWidth().clickable { onOpenDuplicate(dup) }.padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(dup.name, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                                Text("${dup.distanceMeters.toInt()} m", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }

            if (noteFallback) {
                OutlinedTextField(
                    value = noteText,
                    onValueChange = { noteText = it },
                    label = { Text("Describe the missing place") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { onSendNote(noteText) },
                        enabled = !saving && noteText.trim().isNotEmpty(),
                        shape = CircleShape,
                    ) { Text("Send public note") }
                    TextButton(onClick = { noteFallback = false }) { Text("Back") }
                }
            } else if (selectedCategory == null) {
                OutlinedTextField(
                    value = categoryQuery,
                    onValueChange = { categoryQuery = it },
                    label = { Text("What kind of place is it?") },
                    placeholder = { Text("coffee, haircut, dentist…") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Column(Modifier.heightIn(max = 260.dp).verticalScroll(rememberScrollState())) {
                    matchingCategories.forEach { cat ->
                        Row(
                            modifier = Modifier.fillMaxWidth().clickable { selectedCategory = cat }.padding(vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(cat.label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                        }
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                }
                TextButton(onClick = { noteFallback = true }) { Text("Can't find it? Describe it in a note") }
            } else {
                val cat = selectedCategory!!
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(cat.label, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = { selectedCategory = null }) { Text("Change") }
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(if (cat.namedPlace) "Name" else "Name (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                val warnings = OsmEditRules.nameWarnings(name, cat.label)
                warnings.forEach { w ->
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Icon(Icons.Filled.Warning, contentDescription = null, tint = MaterialTheme.colorScheme.error, modifier = Modifier.size(16.dp))
                        Text(w, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                    }
                }
                if (cat.namedPlace) {
                    OutlinedTextField(value = hours, onValueChange = { hours = it }, label = { Text("Opening hours (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = phone, onValueChange = { phone = it }, label = { Text("Phone (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(value = website, onValueChange = { website = it }, label = { Text("Website (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    TriStateChips("Step-free entry", wheelchair, listOf("" to "Not sure", "yes" to "Yes", "limited" to "Partly", "no" to "No")) {
                        wheelchair = it
                    }
                }
                TextButton(onClick = { showTags = !showTags }) {
                    Text(if (showTags) "Hide OpenStreetMap tags" else "Show OpenStreetMap tags")
                }
                if (showTags) {
                    val previewTags = buildMap {
                        putAll(cat.tags)
                        if (name.trim().isNotEmpty()) put("name", name.trim())
                        if (hours.trim().isNotEmpty()) put("opening_hours", hours.trim())
                        if (phone.trim().isNotEmpty()) put("phone", phone.trim())
                        if (website.trim().isNotEmpty()) put("website", website.trim())
                        if (wheelchair.isNotEmpty()) put("wheelchair", wheelchair)
                    }
                    Surface(shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(10.dp)) {
                            previewTags.forEach { (k, v) -> Text("$k=$v", style = MaterialTheme.typography.bodySmall) }
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { seenMyself = !seenMyself }) {
                    Checkbox(checked = seenMyself, onCheckedChange = { seenMyself = it })
                    Text("I've been here and seen it myself", style = MaterialTheme.typography.bodySmall)
                }
                if (session != null) {
                    OutlinedTextField(
                        value = comment,
                        onValueChange = { comment = it },
                        label = { Text("Describe your change (required)") },
                        placeholder = { Text("For example: Add cafe Moonbeam") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Button(
                        onClick = { onCreatePlace(cat, name, hours, phone, website, wheelchair, comment, seenMyself) },
                        enabled = !saving && seenMyself && comment.trim().isNotEmpty() && (!cat.namedPlace || name.trim().isNotEmpty()),
                        shape = CircleShape,
                    ) {
                        if (saving) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                        else Text("Add to OpenStreetMap")
                    }
                } else {
                    Button(
                        onClick = {
                            val summary = buildString {
                                append("Missing place: ")
                                append(if (name.trim().isNotEmpty()) "${name.trim()} (${cat.label})" else cat.label)
                                if (hours.trim().isNotEmpty()) append("\nHours: ${hours.trim()}")
                                if (phone.trim().isNotEmpty()) append("\nPhone: ${phone.trim()}")
                                if (website.trim().isNotEmpty()) append("\nWebsite: ${website.trim()}")
                                if (wheelchair.isNotEmpty()) append("\nStep-free entry: $wheelchair")
                            }
                            onSendNote(summary)
                        },
                        enabled = !saving && seenMyself && (!cat.namedPlace || name.trim().isNotEmpty()),
                        shape = CircleShape,
                    ) {
                        Text("Send as public note")
                    }
                }
            }
        }
    }
}

/** Standalone public note dialog for the Contribute tab. */
@Composable
fun PublicNoteDialog(
    point: LonLat,
    saving: Boolean,
    useTestServer: Boolean,
    onSend: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var text by remember { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (useTestServer) "Leave a note (test server)" else "Leave a public note") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "Describe what is wrong or missing near ${String.format(java.util.Locale.ROOT, "%.5f, %.5f", point.lat, point.lon)}.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("Note") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onSend(text) }, enabled = !saving && text.trim().isNotEmpty()) {
                Text("Send note")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
private fun TriStateChips(
    label: String,
    value: String,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelLarge)
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            options.forEach { (optionValue, optionLabel) ->
                FilterChip(
                    selected = value == optionValue,
                    onClick = { onSelect(optionValue) },
                    label = { Text(optionLabel) },
                )
            }
        }
    }
}
