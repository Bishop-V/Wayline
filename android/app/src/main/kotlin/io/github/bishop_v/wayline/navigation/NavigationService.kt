package io.github.bishop_v.wayline.navigation

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import io.github.bishop_v.wayline.MainActivity
import io.github.bishop_v.wayline.R
import io.github.bishop_v.wayline.ui.hasLocationPermission
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Keeps turn-by-turn guidance alive while the screen is locked or Wayline is in the background.
 * Location is used only during the trip and is never logged or uploaded except to plan or replan the route.
 */
class NavigationService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                _stopRequests.tryEmit(Unit)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE, ACTION_START, null -> {
                // Android 14+ throws SecurityException if a location foreground service starts without location permission.
                if (!hasLocationPermission(this)) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Navigating"
                val subtitle = intent?.getStringExtra(EXTRA_SUBTITLE) ?: "Wayline turn-by-turn guidance active"
                val notification = buildNotification(title, subtitle)
                val started = runCatching {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
                    } else {
                        startForeground(NOTIFICATION_ID, notification)
                    }
                }.isSuccess
                if (!started) {
                    stopSelf()
                    return START_NOT_STICKY
                }
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun ensureChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Turn-by-turn navigation",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Shows the next turn and remaining trip time during active guidance."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(title: String, subtitle: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, NavigationService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_navigation)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(openIntent)
            .addAction(0, "End", stopIntent)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "wayline_navigation"
        private const val NOTIFICATION_ID = 4101
        private const val ACTION_START = "io.github.bishop_v.wayline.action.NAV_START"
        private const val ACTION_UPDATE = "io.github.bishop_v.wayline.action.NAV_UPDATE"
        private const val ACTION_STOP = "io.github.bishop_v.wayline.action.NAV_STOP"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_SUBTITLE = "subtitle"

        private val _stopRequests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        /** Emits when the user taps End on the persistent navigation notification. */
        val stopRequests: SharedFlow<Unit> = _stopRequests.asSharedFlow()

        fun start(context: Context, title: String, subtitle: String) {
            if (!hasLocationPermission(context)) return
            val intent = Intent(context, NavigationService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
            }
            val _ignored = runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun update(context: Context, title: String, subtitle: String) {
            if (!hasLocationPermission(context)) return
            val intent = Intent(context, NavigationService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
            }
            val _ignored = runCatching { context.startService(intent) }
        }

        fun stop(context: Context) {
            val intent = Intent(context, NavigationService::class.java).apply {
                action = ACTION_STOP
            }
            val _ignored = runCatching { context.stopService(intent) }
        }
    }
}
