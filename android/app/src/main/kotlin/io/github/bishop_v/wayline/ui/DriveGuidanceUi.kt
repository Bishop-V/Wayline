package io.github.bishop_v.wayline.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.bishop_v.wayline.core.ArrowPoint
import io.github.bishop_v.wayline.core.DriveGuidance
import io.github.bishop_v.wayline.core.DriveStatus
import io.github.bishop_v.wayline.core.Lane
import io.github.bishop_v.wayline.core.SpeedLimit

private const val DIMMED = 0.45f

/** The lanes before the next turn, from left to right, with the ones to use standing out. */
@Composable
fun LaneStrip(lanes: List<Lane>, modifier: Modifier = Modifier) {
    val color = LocalContentColor.current
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        HorizontalDivider(color = color.copy(alpha = 0.3f))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 8.dp)
                .clearAndSetSemantics { contentDescription = DriveGuidance.laneDescription(lanes) },
            horizontalArrangement = Arrangement.Center,
        ) {
            lanes.forEachIndexed { index, lane ->
                LaneArrows(lane, color, divided = index > 0, modifier = Modifier.weight(1f, fill = false).widthIn(max = 48.dp))
            }
        }
    }
}

@Composable
private fun LaneArrows(lane: Lane, color: Color, divided: Boolean, modifier: Modifier) {
    val drawing = DriveGuidance.laneDrawing(lane)
    val strength = if (lane.usable) 1f else DIMMED
    Canvas(modifier.aspectRatio(1.4f)) {
        if (divided) {
            drawLine(
                color.copy(alpha = DIMMED), Offset.Zero, Offset(0f, size.height), strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())),
            )
        }
        val unit = size.height / 24f
        val left = (size.width - size.height) / 2f + drawing.shift.toFloat() * unit
        fun Path.add(points: List<ArrowPoint>) = points.forEachIndexed { index, point ->
            val x = left + point.x.toFloat() * unit
            val y = point.y.toFloat() * unit
            if (index == 0) moveTo(x, y) else lineTo(x, y)
        }
        for (arrow in drawing.arrows) {
            val path = Path().apply { add(arrow.line); add(arrow.head) }
            drawPath(
                path, color.copy(alpha = if (arrow.dim) strength * DIMMED else strength),
                style = Stroke(width = 2.4f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round),
            )
        }
    }
}

/** The speed limit where it is known, with the current speed beside it. */
@Composable
fun SpeedPanel(drive: DriveStatus, modifier: Modifier = Modifier) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        drive.limit?.let { LimitSign(it) }
        drive.speed?.let { speed ->
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = if (drive.over) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.surface,
                contentColor = if (drive.over) MaterialTheme.colorScheme.onError else MaterialTheme.colorScheme.onSurface,
                shadowElevation = 4.dp,
            ) {
                Column(
                    modifier = Modifier
                        .widthIn(min = 52.dp)
                        .padding(horizontal = 8.dp, vertical = 6.dp)
                        .clearAndSetSemantics {
                            contentDescription = "$speed ${drive.unit.label}" + if (drive.over) ", over the limit" else ""
                        },
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text("$speed", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(drive.unit.label, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
    }
}

// Signs look the same by day and night, like the ones beside the road.
private val signInk = Color(0xFF1B1B1B)
private val signRing = Color(0xFFC5221F)

@Composable
private fun LimitSign(limit: SpeedLimit) {
    val shape = if (limit.square) RoundedCornerShape(6.dp) else CircleShape
    Box(
        modifier = Modifier
            .size(width = if (limit.square) 46.dp else 52.dp, height = if (limit.square) 54.dp else 52.dp)
            .background(Color.White, shape)
            .border(if (limit.square) 2.dp else 5.dp, if (limit.square) signInk else signRing, shape)
            .clearAndSetSemantics { contentDescription = "Speed limit ${limit.value} ${limit.unit.label}" },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (limit.square) Text("LIMIT", color = signInk, fontSize = 9.sp, lineHeight = 10.sp, fontWeight = FontWeight.Bold)
            Text("${limit.value}", color = signInk, fontSize = 20.sp, lineHeight = 22.sp, fontWeight = FontWeight.Bold)
        }
    }
}
