package io.github.bishop_v.wayline.offline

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
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Keeps an offline area download running when the user leaves Wayline, with a progress notification
 * and a Cancel action.
 */
class OfflineDownloadService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
                _cancelRequests.tryEmit(Unit)
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START, ACTION_UPDATE, null -> {
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Downloading offline area"
                val subtitle = intent?.getStringExtra(EXTRA_SUBTITLE) ?: "Preparing…"
                val percent = intent?.getIntExtra(EXTRA_PERCENT, -1) ?: -1
                val notification = buildNotification(title, subtitle, percent)
                val started = runCatching {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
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
            "Offline map downloads",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Shows progress while an offline map area is downloading."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(title: String, subtitle: String, percent: Int): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val cancelIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, OfflineDownloadService::class.java).apply { action = ACTION_CANCEL },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val indeterminate = percent !in 0..100
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_navigation)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setProgress(100, percent.coerceIn(0, 100), indeterminate)
            .setContentIntent(openIntent)
            .addAction(0, "Cancel", cancelIntent)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "wayline_offline_downloads"
        private const val NOTIFICATION_ID = 4102
        private const val ACTION_START = "io.github.bishop_v.wayline.action.OFFLINE_START"
        private const val ACTION_UPDATE = "io.github.bishop_v.wayline.action.OFFLINE_UPDATE"
        private const val ACTION_STOP = "io.github.bishop_v.wayline.action.OFFLINE_STOP"
        private const val ACTION_CANCEL = "io.github.bishop_v.wayline.action.OFFLINE_CANCEL"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_SUBTITLE = "subtitle"
        private const val EXTRA_PERCENT = "percent"

        private val _cancelRequests = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
        val cancelRequests: SharedFlow<Unit> = _cancelRequests.asSharedFlow()

        fun start(context: Context, title: String, subtitle: String, percent: Int = -1) {
            val intent = Intent(context, OfflineDownloadService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_PERCENT, percent)
            }
            val _ignored = runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun update(context: Context, title: String, subtitle: String, percent: Int) {
            val intent = Intent(context, OfflineDownloadService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_PERCENT, percent)
            }
            val _ignored = runCatching { context.startService(intent) }
        }

        fun stop(context: Context) {
            val intent = Intent(context, OfflineDownloadService::class.java).apply {
                action = ACTION_STOP
            }
            val _ignored = runCatching { context.stopService(intent) }
        }
    }
}
