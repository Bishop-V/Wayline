package io.github.bishop_v.wayline

import android.app.Application
import io.github.bishop_v.wayline.core.ContributionsConfig
import io.github.bishop_v.wayline.core.LayerCatalog
import io.github.bishop_v.wayline.core.OsmApi
import io.github.bishop_v.wayline.core.OsmContributeClient
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.WaylineApi
import io.github.bishop_v.wayline.offline.OfflineManager
import okhttp3.OkHttpClient
import org.maplibre.android.MapLibre
import java.util.concurrent.TimeUnit

class WaylineApplication : Application() {
    lateinit var region: Region
        private set
    lateinit var layerCatalog: LayerCatalog
        private set
    lateinit var contributionsConfig: ContributionsConfig
        private set
    lateinit var api: WaylineApi
        private set
    lateinit var osmApi: OsmApi
        private set
    lateinit var osmContribute: OsmContributeClient
        private set
    lateinit var offlineManager: OfflineManager
        private set

    override fun onCreate() {
        super.onCreate()
        MapLibre.getInstance(this)
        region = Region.parse(assets.open("region.json").bufferedReader().use { it.readText() })
        layerCatalog = LayerCatalog.parse(assets.open("styles/layers.json").bufferedReader().use { it.readText() })
        contributionsConfig = runCatching {
            ContributionsConfig.parse(assets.open("contributions.json").bufferedReader().use { it.readText() })
        }.getOrDefault(ContributionsConfig())
        val client = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
        val userAgent = "Wayline-Android/${BuildConfig.VERSION_NAME} (+https://github.com/Bishop-V/Wayline)"
        api = WaylineApi(BuildConfig.WAYLINE_SERVER, client, userAgent)
        osmApi = OsmApi(client = client, userAgent = userAgent)
        osmContribute = OsmContributeClient(client = client, userAgent = userAgent)
        offlineManager = OfflineManager(this, BuildConfig.WAYLINE_SERVER, client, userAgent)
    }
}
