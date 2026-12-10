package io.github.bishop_v.wayline

import android.app.Application
import io.github.bishop_v.wayline.core.Region
import io.github.bishop_v.wayline.core.WaylineApi
import okhttp3.OkHttpClient
import org.maplibre.android.MapLibre
import java.util.concurrent.TimeUnit

class WaylineApplication : Application() {
    lateinit var region: Region
        private set
    lateinit var api: WaylineApi
        private set

    override fun onCreate() {
        super.onCreate()
        MapLibre.getInstance(this)
        region = Region.parse(assets.open("region.json").bufferedReader().use { it.readText() })
        val client = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
        api = WaylineApi(
            BuildConfig.WAYLINE_SERVER,
            client,
            "Wayline-Android/${BuildConfig.VERSION_NAME} (+https://github.com/Bishop-V/Wayline)",
        )
    }
}
