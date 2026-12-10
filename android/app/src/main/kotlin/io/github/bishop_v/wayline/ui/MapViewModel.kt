package io.github.bishop_v.wayline.ui

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.github.bishop_v.wayline.BuildConfig
import io.github.bishop_v.wayline.WaylineApplication
import io.github.bishop_v.wayline.core.Journey
import io.github.bishop_v.wayline.core.LonLat
import io.github.bishop_v.wayline.core.NativeStyle
import io.github.bishop_v.wayline.core.Place
import io.github.bishop_v.wayline.core.Service
import io.github.bishop_v.wayline.core.TravelMode
import io.github.bishop_v.wayline.core.WaylineException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** The start of a trip: where you are, or a place you chose. */
sealed interface Origin {
    val label: String

    data object MyLocation : Origin {
        override val label = "Your location"
    }

    data class Chosen(val place: Place) : Origin {
        override val label get() = place.name
    }
}

data class Directions(
    val origin: Origin,
    val destination: Place,
    val mode: TravelMode,
    val journeys: List<Journey> = emptyList(),
    val selected: Int = 0,
    val loading: Boolean = false,
    val error: String? = null,
)

enum class SearchTarget { PLACE, ORIGIN }

class MapViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as WaylineApplication
    val region = app.region
    private val api = app.api

    var query by mutableStateOf("")
        private set
    var searchOpen by mutableStateOf(false)
        private set
    var searchTarget by mutableStateOf(SearchTarget.PLACE)
        private set
    var results by mutableStateOf<List<Place>>(emptyList())
        private set
    var searching by mutableStateOf(false)
        private set
    var searchError by mutableStateOf<String?>(null)
        private set
    var selected by mutableStateOf<Place?>(null)
        private set
    var directions by mutableStateOf<Directions?>(null)
        private set
    var message by mutableStateOf<String?>(null)
        private set
    private var archiveUrl by mutableStateOf<String?>(null)

    private var searchJob: Job? = null
    private var routeJob: Job? = null
    private var addressJob: Job? = null

    /** Set by the map: where the camera is, so search prefers nearby places. */
    var cameraCenter: () -> LonLat = { region.center }

    /** The person's latest position, while location is on. */
    var myLocation by mutableStateOf<LonLat?>(null)
        private set
    private fun currentLocation() = myLocation

    fun onLocation(point: LonLat) {
        val first = myLocation == null
        myLocation = point
        if (first) locationAvailable()
    }

    init {
        viewModelScope.launch {
            archiveUrl = api.mapArchiveUrl(region.config.archive)
        }
    }

    private val styles = mutableMapOf<Pair<Boolean, String>, String>()

    /** The map style with the server's address filled in, or null while the map archive is being found. */
    fun style(dark: Boolean): String? {
        val archive = archiveUrl ?: return null
        return styles.getOrPut(dark to archive) {
            val file = if (dark) "styles/dark.json" else "styles/light.json"
            val json = app.assets.open(file).bufferedReader().use { it.readText() }
            NativeStyle.resolve(json, BuildConfig.WAYLINE_SERVER, archive)
        }
    }

    fun openSearch(target: SearchTarget = SearchTarget.PLACE) {
        searchTarget = target
        searchOpen = true
        if (target == SearchTarget.ORIGIN) updateQuery("")
    }

    fun closeSearch() {
        searchOpen = false
        searchJob?.cancel()
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
        }
    }

    fun updateQuery(text: String) {
        query = text
        searchError = null
        searchJob?.cancel()
        if (text.isBlank()) {
            results = emptyList()
            searching = false
            return
        }
        searchJob = viewModelScope.launch {
            delay(250)
            searching = true
            try {
                results = api.geocode(text.trim(), currentLocation() ?: cameraCenter())
                if (results.isEmpty()) searchError = "No places match \"${text.trim()}\"."
            } catch (error: WaylineException) {
                searchError = error.message
            } finally {
                searching = false
            }
        }
    }

    fun clearSearch() {
        updateQuery("")
        if (!searchOpen) selected = null
    }

    fun choose(place: Place) {
        searchOpen = false
        if (searchTarget == SearchTarget.ORIGIN) {
            searchTarget = SearchTarget.PLACE
            query = selected?.name ?: ""
            results = emptyList()
            directions?.let { setDirections(it.copy(origin = Origin.Chosen(place))) }
            return
        }
        query = place.name
        selected = place
        directions = null
    }

    fun chooseMyLocationAsOrigin() {
        searchOpen = false
        searchTarget = SearchTarget.PLACE
        query = selected?.name ?: ""
        directions?.let { setDirections(it.copy(origin = Origin.MyLocation)) }
    }

    /** A place someone tapped on the map, such as a shop label. */
    fun selectMapPlace(place: Place) {
        searchOpen = false
        selected = place
        query = place.name
        directions = null
    }

    /** A long press drops a pin, then names it with the nearest street address. */
    fun dropPin(point: LonLat) {
        if (!region.onMap(point)) {
            message = "Wayline's map covers ${region.config.area ?: region.name} for now."
            return
        }
        val pin = Place.droppedPin(point)
        selectMapPlace(pin)
        addressJob?.cancel()
        addressJob = viewModelScope.launch {
            val address = runCatching { api.nearbyAddress(point) }.getOrNull() ?: return@launch
            if (selected?.id == pin.id) {
                val named = Place.droppedPin(point, address)
                selected = named
                query = named.name
            }
        }
    }

    fun dismissPlace() {
        selected = null
        query = ""
        results = emptyList()
    }

    fun startDirections(place: Place) {
        val origin = if (currentLocation() != null) Origin.MyLocation else null
        val mode = if (region.coverageAt(place.point, Service.TRANSIT) != null) TravelMode.TRANSIT else TravelMode.CAR
        val start = Directions(origin ?: Origin.MyLocation, place, mode)
        if (origin == null) {
            directions = start.copy(error = "Choose a starting point, or turn on location.")
            return
        }
        setDirections(start)
    }

    fun setMode(mode: TravelMode) {
        directions?.let { if (it.mode != mode) setDirections(it.copy(mode = mode)) }
    }

    fun selectJourney(index: Int) {
        directions = directions?.copy(selected = index)
    }

    fun closeDirections() {
        routeJob?.cancel()
        directions = null
    }

    fun retryDirections() {
        directions?.let { setDirections(it) }
    }

    /** Location has its first fix, so a trip waiting for a start can go ahead. */
    private fun locationAvailable() {
        val current = directions ?: return
        if (current.origin == Origin.MyLocation && current.journeys.isEmpty() && !current.loading) setDirections(current)
    }

    fun messageShown() {
        message = null
    }

    private fun setDirections(next: Directions) {
        routeJob?.cancel()
        val from = when (val origin = next.origin) {
            Origin.MyLocation -> currentLocation()
            is Origin.Chosen -> origin.place.point
        }
        if (from == null) {
            directions = next.copy(journeys = emptyList(), loading = false, error = "Choose a starting point, or turn on location.")
            return
        }
        val transit = next.mode == TravelMode.TRANSIT
        val service = if (transit) Service.TRANSIT else Service.ROUTING
        if (region.coverageAt(from, service) == null || region.coverageAt(next.destination.point, service) == null) {
            val what = if (transit) "Transit directions" else "Directions"
            directions = next.copy(journeys = emptyList(), loading = false,
                error = "$what work within ${region.coverageNames(service)} for now.")
            return
        }
        directions = next.copy(journeys = emptyList(), selected = 0, loading = true, error = null)
        routeJob = viewModelScope.launch {
            try {
                val journeys = api.plan(from, next.destination.point, next.mode)
                directions = directions?.copy(journeys = journeys, loading = false,
                    error = if (journeys.isEmpty()) "No ${next.mode.label.lowercase()} routes found." else null)
            } catch (error: CancellationException) {
                throw error
            } catch (error: WaylineException) {
                directions = directions?.copy(loading = false, error = error.message)
            }
        }
    }
}
