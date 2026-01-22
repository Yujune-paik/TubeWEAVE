'use client';

import { useEffect, useRef, useState } from "react";

/**
 * TubeDropDisplay-MVP
 * Single-file React + Canvas scaffold for:
 *  - Spline (one-stroke) path editing on a 2D canvas
 *  - Image/Text import to define target picture
 *  - 1D sampling of the image along the path (arc-length parameterization)
 *  - Drop schedule synthesis (PWM / AM / 1-bit Dither)
 *  - 2D preview rendering of droplets along the path
 *  - 1D timeline view of target vs. synthesized signal
 *  - JSON/CSV export of the drop schedule
 *
 * Tailwind for styling. No external chart/UI libs.
 * Default export is a React component that should render in ChatGPT Canvas preview.
 */

// ---------- Utility ----------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Physical unit conversion functions
const mmToPx = (mm, mmPerPixel) => mm / mmPerPixel;
const pxToMm = (px, mmPerPixel) => px * mmPerPixel;

// EHD parameter mapping functions
// CSV values: dense(80,70,0,1500,0.135), sparse(73,70,0,2000,0.05)
const DENSE_PARAMS = { ch0: 80, ch1: 70, ch2: 0, duration_base: 1500, resistance_factor: 0.135 };
const SPARSE_PARAMS = { ch0: 73, ch1: 70, ch2: 0, duration_base: 2000, resistance_factor: 0.05 };

// Convert density level (1-10) to EHD parameters using linear interpolation
const densityLevelToEHDParams = (densityLevel, calibration = null) => {
  const level = clamp(densityLevel, 1, 10);
  const ratio = (level - 1) / 9; // 0-1に正規化 (1→0, 10→1)

  // Use calibration params if provided, otherwise use defaults
  const denseParams = calibration ? {
    ch0: calibration.denseCh0,
    ch1: calibration.ch1,
    ch2: 0,
    duration_base: calibration.denseDuration,
    resistance_factor: calibration.denseResistance
  } : DENSE_PARAMS;

  const sparseParams = calibration ? {
    ch0: calibration.sparseCh0,
    ch1: calibration.ch1,
    ch2: 0,
    duration_base: calibration.sparseDuration,
    resistance_factor: calibration.sparseResistance
  } : SPARSE_PARAMS;

  return {
    ch0: Math.round(lerp(sparseParams.ch0, denseParams.ch0, ratio)),
    ch1: denseParams.ch1, // 共通値
    ch2: denseParams.ch2, // 共通値
    duration_base: Math.round(lerp(sparseParams.duration_base, denseParams.duration_base, ratio)),
    resistance_factor: lerp(sparseParams.resistance_factor, denseParams.resistance_factor, ratio)
  };
};

// Convert segments to EHD steps with resistance accumulation
const segmentsToEHDSteps = (segments, feedSpeedMmPerSec = 10, maxSteps = 50, calibration = null, tubeLengthCm = 30) => {
  // Get ch1 from calibration or use default
  const ch1Value = calibration?.ch1 ?? 70;

  if (!segments || segments.length === 0) {
    // No segments: return single step covering entire tube with ch0=0, ch1=calibration value, duration=1500
    return [{
      ch0: 0,
      ch1: ch1Value,
      duration: 1500
    }];
  }

  // Sort segments by start position
  const sortedSegments = [...segments].sort((a, b) => a.startCm - b.startCm);
  const steps = [];
  let currentPos = 0;

  for (let i = 0; i < sortedSegments.length && steps.length < maxSteps; i++) {
    const seg = sortedSegments[i];

    // Add gap step if there's a gap before this segment
    if (seg.startCm > currentPos) {
      const gapLengthCm = seg.startCm - currentPos;
      const gapDurationMs = Math.round((gapLengthCm * 10 / feedSpeedMmPerSec) * 1000);
      steps.push({
        ch0: 0,
        ch1: ch1Value,
        duration: Math.max(1000, gapDurationMs) // minimum 1000ms for gaps
      });
    }

    // Add segment step
    const ehdParams = densityLevelToEHDParams(seg.densityLevel, calibration);
    const segmentLengthMm = (seg.endCm - seg.startCm) * 10; // cm to mm
    const baseDurationMs = (segmentLengthMm / feedSpeedMmPerSec) * 1000;
    const adjustedDuration = Math.round(baseDurationMs);

    steps.push({
      ch0: ehdParams.ch0,
      ch1: ehdParams.ch1,
      duration: Math.max(1000, adjustedDuration) // minimum 1000ms
    });

    currentPos = seg.endCm;
  }

  // Add final gap if there's space after the last segment
  if (currentPos < tubeLengthCm) {
    const gapLengthCm = tubeLengthCm - currentPos;
    const gapDurationMs = Math.round((gapLengthCm * 10 / feedSpeedMmPerSec) * 1000);
    steps.push({
      ch0: 0,
      ch1: ch1Value,
      duration: Math.max(1000, gapDurationMs) // minimum 1000ms for gaps
    });
  }

  return steps;
};

// Check if two segments overlap
const segmentsOverlap = (seg1, seg2) => {
  return seg1.startCm < seg2.endCm && seg2.startCm < seg1.endCm;
};

// Find the next available position for a new segment
const findNextAvailablePosition = (segments, preferredStart, preferredLength, tubeLength) => {
  const sortedSegments = [...segments].sort((a, b) => a.startCm - b.startCm);

  // Try the preferred position first
  const preferredEnd = preferredStart + preferredLength;
  if (preferredEnd <= tubeLength) {
    const newSegment = { startCm: preferredStart, endCm: preferredEnd };
    const hasOverlap = sortedSegments.some(seg => segmentsOverlap(seg, newSegment));
    if (!hasOverlap) {
      return { startCm: preferredStart, endCm: preferredEnd };
    }
  }

  // Find gaps between existing segments
  let currentPos = 0;
  for (const seg of sortedSegments) {
    if (currentPos + preferredLength <= seg.startCm) {
      return { startCm: currentPos, endCm: currentPos + preferredLength };
    }
    currentPos = seg.endCm;
  }

  // Try at the end
  if (currentPos + preferredLength <= tubeLength) {
    return { startCm: currentPos, endCm: currentPos + preferredLength };
  }

  // If no space available, return null
  return null;
};

function catmullRom(p0, p1, p2, p3, t) {
  // Catmull-Rom with tension=0.5 (centripetal variant would need different parameterization)
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x:
      0.5 *
      ((2 * p1.x) +
        (-p0.x + p2.x) * t +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y:
      0.5 *
      ((2 * p1.y) +
        (-p0.y + p2.y) * t +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

function sampleCatmullRom(points, samplesPerSegment = 20) {
  if (points.length < 2) return points.slice();
  const n = points.length;
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = i === 0 ? points[0] : points[i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = i + 2 < n ? points[i + 2] : points[n - 1];
    for (let j = 0; j < samplesPerSegment; j++) {
      const t = j / samplesPerSegment;
      out.push(catmullRom(p0, p1, p2, p3, t));
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

function resampleUniform(pts, stepPx = 2) {
  if (pts.length === 0) return [];
  const out = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const segLen = dist(a, b);
    let t = stepPx - acc;
    while (t <= segLen) {
      const u = t / segLen;
      out.push({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) });
      t += stepPx;
    }
    acc = (segLen + acc) % stepPx;
  }
  return out;
}

function grayscaleAt(imageData, x, y) {
  const { width, data } = imageData;
  const xi = Math.floor(clamp(x, 0, width - 1));
  const yi = Math.floor(clamp(y, 0, imageData.height - 1));
  const idx = (yi * width + xi) * 4;
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  // normalized [0,1], perceptual grayscale
  const gray = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return gray;
}

// Sample average intensity (1 - grayscale) along a straight line between two points
function averageIntensityAlongLine(imageData, p0, p1, samples = 100) {
  if (!imageData || !p0 || !p1) return 0;
  let acc = 0;
  const n = Math.max(1, samples);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = lerp(p0.x, p1.x, t);
    const y = lerp(p0.y, p1.y, t);
    const intensity = 1 - grayscaleAt(imageData, x, y);
    acc += clamp(intensity, 0, 1);
  }
  return acc / (n + 1);
}

// Build Direct Schedule Editor-like segments from consecutive control points
// Each consecutive pair of points is treated as a physical segment with specified length
// cmPerSegment can be a number (uniform) or array (per-segment lengths)
function buildSegmentsFromPointsLinear(points, imageData, cmPerSegment = 10, samplesPerSegment = 120) {
  const segments = [];
  if (!Array.isArray(points) || points.length < 2) {
    return { segments, tubeLengthCm: 0 };
  }
  let cursorCm = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const avgIntensity = averageIntensityAlongLine(imageData, p0, p1, samplesPerSegment);
    const level = Math.max(1, Math.min(10, Math.round(avgIntensity * 9) + 1));
    const startCm = cursorCm;
    // Support both uniform length (number) and per-segment lengths (array)
    const segmentLength = Array.isArray(cmPerSegment) ? (cmPerSegment[i] || 10) : cmPerSegment;
    const endCm = cursorCm + segmentLength;
    // Store avgIntensity so we can detect "no content" segments later
    segments.push({ startCm, endCm, densityLevel: level, avgIntensity });
    cursorCm = endCm;
  }
  return { segments, tubeLengthCm: cursorCm };
}

function drawCircle(ctx, x, y, r, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function toCSV(rows, header) {
  const esc = (s) => `"${String(s).replaceAll('"', '""')}"`;
  const lines = [];
  if (header) lines.push(header.map(esc).join(","));
  for (const row of rows) lines.push(row.map(esc).join(","));
  return lines.join("\n");
}

// Resize handle rendering function
function drawResizeHandles(ctx, obj) {
  const handleSize = 8;
  const handles = [
    { id: 'nw', x: obj.x - handleSize / 2, y: obj.y - handleSize / 2 },
    { id: 'ne', x: obj.x + obj.width - handleSize / 2, y: obj.y - handleSize / 2 },
    { id: 'sw', x: obj.x - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
    { id: 'se', x: obj.x + obj.width - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
    { id: 'n', x: obj.x + obj.width / 2 - handleSize / 2, y: obj.y - handleSize / 2 },
    { id: 's', x: obj.x + obj.width / 2 - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
    { id: 'e', x: obj.x + obj.width - handleSize / 2, y: obj.y + obj.height / 2 - handleSize / 2 },
    { id: 'w', x: obj.x - handleSize / 2, y: obj.y + obj.height / 2 - handleSize / 2 }
  ];

  handles.forEach(handle => {
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(handle.x, handle.y, handleSize, handleSize);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.strokeRect(handle.x, handle.y, handleSize, handleSize);
  });
}

// Content object rendering functions
function drawContentObject(ctx, obj, isSelected = false, editingTextId = null) {
  ctx.save();

  // Apply rotation if any
  if (obj.rotation) {
    ctx.translate(obj.x + obj.width / 2, obj.y + obj.height / 2);
    ctx.rotate((obj.rotation * Math.PI) / 180);
    ctx.translate(-(obj.x + obj.width / 2), -(obj.y + obj.height / 2));
  }

  switch (obj.type) {
    case 'text':
      ctx.fillStyle = obj.color || '#000000';
      ctx.font = `${obj.fontWeight || 'normal'} ${obj.fontSize || 24}px ${obj.fontFamily || 'Inter'}, ui-sans-serif, system-ui`;
      ctx.textAlign = obj.textAlign || 'center';
      ctx.textBaseline = 'middle';

      // Calculate text position based on alignment
      const textX = obj.x + obj.width / 2;
      const textY = obj.y + obj.height / 2;

      // Draw text with editing indicator
      if (obj.id === editingTextId) {
        // Draw editing background
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.fillRect(obj.x - 2, obj.y - 2, obj.width + 4, obj.height + 4);

        // Draw text with cursor
        ctx.fillStyle = obj.color || '#000000';
        ctx.fillText(obj.text || '', textX, textY);

        // Draw cursor
        const textWidth = ctx.measureText(obj.text || '').width;
        ctx.fillStyle = obj.color || '#000000';
        const cursorX = obj.textAlign === 'left' ? obj.x + textWidth :
          obj.textAlign === 'right' ? obj.x + obj.width - textWidth :
            textX + textWidth / 2;
        ctx.fillRect(cursorX, textY - (obj.fontSize || 24) / 2, 1, obj.fontSize || 24);
      } else {
        ctx.fillText(obj.text || '', textX, textY);
      }
      break;

    case 'rectangle':
      // Invert slider: higher value = darker (rightmost is darkest)
      const rectLevel = obj.grayscaleValue !== undefined ? obj.grayscaleValue : 0;
      const rectGray = 1 - rectLevel;
      const rectColor = `rgb(${Math.round(255 * rectGray)}, ${Math.round(255 * rectGray)}, ${Math.round(255 * rectGray)})`;

      ctx.fillStyle = rectColor;
      ctx.fillRect(obj.x, obj.y, obj.width, obj.height);

      ctx.strokeStyle = rectColor;
      ctx.lineWidth = 2;
      ctx.strokeRect(obj.x, obj.y, obj.width, obj.height);
      break;

    case 'circle':
      // Invert slider: higher value = darker (rightmost is darkest)
      const circleLevel = obj.grayscaleValue !== undefined ? obj.grayscaleValue : 0;
      const circleGray = 1 - circleLevel;
      const circleColor = `rgb(${Math.round(255 * circleGray)}, ${Math.round(255 * circleGray)}, ${Math.round(255 * circleGray)})`;

      ctx.fillStyle = circleColor;
      ctx.beginPath();
      ctx.arc(obj.x + obj.width / 2, obj.y + obj.height / 2, Math.min(obj.width, obj.height) / 2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = circleColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(obj.x + obj.width / 2, obj.y + obj.height / 2, Math.min(obj.width, obj.height) / 2, 0, Math.PI * 2);
      ctx.stroke();
      break;

    case 'line':
      // Use black color for line
      const lineColor = '#000000';

      ctx.strokeStyle = lineColor;
      ctx.lineWidth = obj.strokeWidth || 2;
      if (obj.lineDash) {
        ctx.setLineDash(obj.lineDash);
      }

      const startX = obj.startX !== undefined ? obj.startX : obj.x;
      const startY = obj.startY !== undefined ? obj.startY : obj.y;
      const endX = obj.endX !== undefined ? obj.endX : obj.x + obj.width;
      const endY = obj.endY !== undefined ? obj.endY : obj.y + obj.height;

      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // Lines don't have arrows - only draw the line

      ctx.setLineDash([]);
      break;

    case 'arrow':
      // Use black color for arrow
      const arrowColor = '#000000';

      ctx.strokeStyle = arrowColor;
      ctx.lineWidth = obj.strokeWidth || 2;
      if (obj.lineDash) {
        ctx.setLineDash(obj.lineDash);
      }

      const arrowStartX = obj.startX !== undefined ? obj.startX : obj.x;
      const arrowStartY = obj.startY !== undefined ? obj.startY : obj.y;
      const arrowEndX = obj.endX !== undefined ? obj.endX : obj.x + obj.width;
      const arrowEndY = obj.endY !== undefined ? obj.endY : obj.y + obj.height;

      // Draw arrow line
      ctx.beginPath();
      ctx.moveTo(arrowStartX, arrowStartY);
      ctx.lineTo(arrowEndX, arrowEndY);
      ctx.stroke();

      // Draw arrow head
      const angle = Math.atan2(arrowEndY - arrowStartY, arrowEndX - arrowStartX);
      const arrowLength = 10;
      const arrowAngle = Math.PI / 6; // 30 degrees

      ctx.fillStyle = arrowColor;
      ctx.beginPath();
      ctx.moveTo(arrowEndX, arrowEndY);
      ctx.lineTo(
        arrowEndX - arrowLength * Math.cos(angle - arrowAngle),
        arrowEndY - arrowLength * Math.sin(angle - arrowAngle)
      );
      ctx.lineTo(
        arrowEndX - arrowLength * Math.cos(angle + arrowAngle),
        arrowEndY - arrowLength * Math.sin(angle + arrowAngle)
      );
      ctx.closePath();
      ctx.fill();

      ctx.setLineDash([]);
      break;

    case 'image':
      if (obj.image) {
        // Apply opacity, brightness, and contrast
        ctx.globalAlpha = obj.opacity || 1.0;

        // Apply brightness, contrast, and grayscale filters
        const brightness = obj.brightness || 1.0;
        const contrast = obj.contrast || 1.0;

        // Create filter string for brightness, contrast, and grayscale
        // Note: grayscale(100%) is applied in the offscreen canvas rendering
        ctx.filter = `brightness(${brightness}) contrast(${contrast})`;

        // Draw image
        ctx.drawImage(obj.image, obj.x, obj.y, obj.width, obj.height);

        // Reset filter
        ctx.filter = 'none';
      }
      break;
  }

  // Draw selection outline
  if (isSelected) {
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(obj.x - 2, obj.y - 2, obj.width + 4, obj.height + 4);
    ctx.setLineDash([]);
  }

  ctx.restore();
}

// Pattern area rendering function
function drawPatternArea(ctx, area, isSelected = false) {
  ctx.save();

  // Draw area outline
  ctx.strokeStyle = isSelected ? '#3b82f6' : '#ffffff';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.strokeRect(area.x, area.y, area.width, area.height);
  ctx.setLineDash([]);

  // Draw area label
  ctx.fillStyle = '#ffffff';
  ctx.font = '12px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`${area.patternType}`, area.x + 5, area.y + 5);

  ctx.restore();
}

// Pattern generation functions
function generateZigzagPattern(startPoint, endPoint, params) {
  const { topFolds, bottomFolds, tubeWidth } = params;
  const points = [];

  const startX = startPoint.x;
  const startY = startPoint.y;
  const endX = endPoint.x;
  const endY = endPoint.y;
  const width = endX - startX;
  const height = endY - startY;

  // Calculate fold positions
  const topFoldPositions = [];
  const bottomFoldPositions = [];

  for (let i = 0; i <= topFolds; i++) {
    topFoldPositions.push(startX + (width * i) / topFolds);
  }

  for (let i = 0; i <= bottomFolds; i++) {
    bottomFoldPositions.push(startX + (width * i) / bottomFolds);
  }

  // Generate zigzag path: alternate between top and bottom fold positions
  let currentY = startY;
  let goingDown = true;
  let topIndex = 0;
  let bottomIndex = 0;
  let stepCount = 0;
  const maxSteps = 1000; // Safety limit

  while (currentY <= endY && stepCount < maxSteps) {
    if (goingDown) {
      // Going from top to bottom
      const x = topFoldPositions[topIndex % topFoldPositions.length];
      points.push({ x, y: currentY });

      // Move down by tube width
      currentY += tubeWidth;
      if (currentY >= endY) {
        points.push({ x, y: endY });
        break;
      }

      // Switch to going up
      goingDown = false;
      topIndex++;
    } else {
      // Going from bottom to top
      const x = bottomFoldPositions[bottomIndex % bottomFoldPositions.length];
      points.push({ x, y: currentY });

      // Move down by tube width
      currentY += tubeWidth;
      if (currentY >= endY) {
        points.push({ x, y: endY });
        break;
      }

      // Switch to going down
      goingDown = true;
      bottomIndex++;
    }
    stepCount++;
  }

  return points;
}

function generateParallelPattern(startPoint, endPoint, params) {
  const { topFolds, orientation = 'vertical' } = params; // orientation: 'vertical' | 'horizontal'
  const points = [];

  const startX = startPoint.x;
  const startY = startPoint.y;
  const endX = endPoint.x;
  const endY = endPoint.y;
  const width = endX - startX;
  const height = endY - startY;

  // Calculate number of alternating points from fold count
  const foldCount = topFolds;
  const totalPoints = Math.max(1, foldCount * 2);

  if (orientation === 'horizontal') {
    // Move along Y, alternate X between start and end
    for (let i = 0; i <= totalPoints; i++) {
      const y = startY + (height * i) / totalPoints;
      const x = (i % 2 === 0) ? startX : endX;
      points.push({ x, y });
    }
  } else {
    // Default vertical: move along X, alternate Y between start and end
    for (let i = 0; i <= totalPoints; i++) {
      const x = startX + (width * i) / totalPoints;
      const y = (i % 2 === 0) ? startY : endY;
      points.push({ x, y });
    }
  }

  return points;
}

// Helper to build a folded path with fixed 15cm margins top/bottom/left/right
function generateParallelWithMargins(startPoint, endPoint, params, mmPerPixel, physicalUnits) {
  // 15cm = 150mm → px
  const marginPx = mmToPx(150, mmPerPixel);
  // Constrain start/end inside margins box
  const start = { x: Math.max(startPoint.x, marginPx), y: Math.max(startPoint.y, marginPx) };
  const end = { x: Math.min(endPoint.x, mmToPx(physicalUnits.canvasWidthMm, mmPerPixel) - marginPx), y: Math.min(endPoint.y, mmToPx(physicalUnits.canvasHeightMm, mmPerPixel) - marginPx) };
  // orientationはparamsに含まれている前提。ここでは単純に渡す。
  return generateParallelPattern(start, end, params);
}

function generateWavePattern(startPoint, endPoint, params) {
  const { spacing, amplitude, frequency } = params;
  const points = [];

  const startX = startPoint.x;
  const startY = startPoint.y;
  const endX = endPoint.x;
  const endY = endPoint.y;
  const width = endX - startX;
  const height = endY - startY;
  const numLines = Math.floor(height / spacing);

  for (let i = 0; i < numLines; i++) {
    const lineY = startY + i * spacing;

    // Use adaptive step size for smoother curves
    const stepSize = Math.max(1, width / 100);
    for (let j = 0; j <= width; j += stepSize) {
      const waveX = startX + j;
      const waveY = lineY + Math.sin(j * frequency) * amplitude;
      if (waveY >= startY && waveY <= endY) {
        points.push({ x: waveX, y: waveY });
      }
    }
    // Ensure we always have the end point
    if (width > 0) {
      const endWaveY = lineY + Math.sin(width * frequency) * amplitude;
      if (endWaveY >= startY && endWaveY <= endY) {
        points.push({ x: endX, y: endWaveY });
      }
    }
  }

  return points;
}

function generatePatternPoints(patternType, startPoint, endPoint, params) {
  // Only parallel is supported now; ignore others
  return generateParallelPattern(startPoint, endPoint, params);
}

// ---------- Main Component ----------
export default function TubeDropDisplayMVP() {
  // Prevent hydration mismatch by only rendering on client
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  // Canvas & sizes
  const mainCanvasRef = useRef(null);
  const offscreenRef = useRef(null); // offscreen for image/text
  const tubeVisualizationRef = useRef(null); // for tube visualization
  const manualEditorRef = useRef(null); // for direct schedule editor
  const displayEditorRef = useRef(null); // for display view segment editor
  const clearLoopRef = useRef(null); // for clear loop interval

  const [canvasW, setCanvasW] = useState(900);
  const [canvasH, setCanvasH] = useState(600);

  // Path editing
  const [points, setPoints] = useState([]);
  const [dragIdx, setDragIdx] = useState(-1);
  const [hoverIdx, setHoverIdx] = useState(-1);

  // Image/Text target
  const [imgObj, setImgObj] = useState(null);
  const [imgData, setImgData] = useState(null); // ImageData for sampling
  const [useText, setUseText] = useState(true);
  const [textInput, setTextInput] = useState("");
  const [textSize, setTextSize] = useState(160);

  // View modes: 'content' (edit content), 'path' (edit path), 'display' (view only)
  const [viewMode, setViewMode] = useState('content');

  // Content editing parameters
  const [contentBrightness, setContentBrightness] = useState(1.0); // 0.0 (black) to 2.0 (white)
  const [contentContrast, setContentContrast] = useState(1.0); // 0.5 to 2.0
  const [contentPosition, setContentPosition] = useState({ x: 0, y: 0 }); // Offset from center

  // Content objects system (PowerPoint-like)
  const [contentObjects, setContentObjects] = useState([]);
  const [selectedObjectId, setSelectedObjectId] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [toolMode, setToolMode] = useState('select'); // 'select', 'text', 'rectangle', 'circle', 'line'
  const [resizeHandle, setResizeHandle] = useState(null); // 'nw', 'ne', 'sw', 'se', 'n', 's', 'e', 'w'
  const [resizeStart, setResizeStart] = useState({ x: 0, y: 0, width: 0, height: 0 });
  const [editingTextId, setEditingTextId] = useState(null); // ID of text object being edited inline
  const [lineDrawing, setLineDrawing] = useState(null); // { startX, startY, endX, endY } or null for line drawing

  // Pattern system
  const [patternMode, setPatternMode] = useState(false); // Enable pattern mode
  const [selectedPatternType, setSelectedPatternType] = useState('parallel'); // keep only 'parallel'
  const [patternStartPoint, setPatternStartPoint] = useState(null); // { x, y } or null
  const [patternEndPoint, setPatternEndPoint] = useState(null); // { x, y } or null
  const [patternParams, setPatternParams] = useState({
    topFolds: 5, // Number of folds (used by parallel)
    tubeWidth: 4,
    spacing: 8,
    orientation: 'vertical'
  });

  // Physical pattern parameters (in mm)
  const [physicalPatternParams, setPhysicalPatternParams] = useState({
    tubeSpacingMm: 2.0,    // Spacing between tube lines in mm
    amplitudeMm: 4.0,      // Wave amplitude in mm
    frequencyPerMm: 0.1,   // Wave frequency per mm
  });

  // (Removed) 30本自動生成機能

  // Physical unit settings (Illustrator-like) - moved up to avoid initialization order issues
  const [physicalUnits, setPhysicalUnits] = useState({
    canvasWidthMm: 180,    // Canvas width in mm (900px * 0.2mm/px)
    canvasHeightMm: 120,   // Canvas height in mm (600px * 0.2mm/px)
    tubeDiameterMm: 0.5,   // Tube inner diameter in mm
    tubeWallThicknessMm: 0.1, // Tube wall thickness in mm
    contentScaleMm: 1.0,   // Content scale factor (1.0 = 100%)
  });

  // Rendering params
  const [mode, setMode] = useState("PWM"); // PWM | AM | DITHER
  const [mmPerPixel, setMmPerPixel] = useState(0.2); // physical scale
  const [feedSpeed, setFeedSpeed] = useState(80); // mm/s
  const [minSpacingMm, setMinSpacingMm] = useState(0.3);
  const [widthMinMm, setWidthMinMm] = useState(0.2);
  const [widthMaxMm, setWidthMaxMm] = useState(1.0);
  const [sigmaMm, setSigmaMm] = useState(0.25);
  const [sampleStepPx, setSampleStepPx] = useState(2);
  const [threshold, setThreshold] = useState(0.5); // for dithering/2bit
  const [tubeVisualizationScale, setTubeVisualizationScale] = useState(1); // scale for tube visualization

  // ----- ESP32 connection (WebSocket) -----
  const [espIp, setEspIp] = useState("");
  const [ws, setWs] = useState(null);
  const [wsStatus, setWsStatus] = useState("disconnected"); // disconnected | connecting | connected
  const [wsLogs, setWsLogs] = useState([]);

  // Imported pattern (JSON) state
  const fileInputRef = useRef(null);
  const [importedSteps, setImportedSteps] = useState(null); // Array<{ ch0, ch1, duration }>
  const [importedMeta, setImportedMeta] = useState(null); // { name, totalSteps, note? }

  // Image upload state
  const imageInputRef = useRef(null);

  // Canvas-based tube length (integer cm) for conversion when sending Canvas pattern
  const [canvasTubeLengthCm, setCanvasTubeLengthCm] = useState(30);

  // Path Editor: segment length control
  const [pathSegmentLengths, setPathSegmentLengths] = useState([]); // Array<number> - cm per segment (always 1cm increments)
  const [showPathGrid, setShowPathGrid] = useState(false);
  const [editingSegmentLengths, setEditingSegmentLengths] = useState({}); // Temporary string values for editing { index: "value" }
  const [editingTotalLength, setEditingTotalLength] = useState(null); // Temporary string value for editing total length

  // Toast (popup) state
  const [toast, setToast] = useState({ visible: false, message: "", type: "info" });
  const triggerToast = (message, type = "info") => {
    setToast({ visible: true, message, type });
    setTimeout(() => setToast((t) => ({ ...t, visible: false })), 2500);
  };

  const appendLog = (msg) => {
    setWsLogs((logs) => {
      const next = [...logs, { t: new Date().toLocaleTimeString(), msg }];
      return next.slice(-200);
    });
  };

  const connectWs = () => {
    if (!espIp) {
      appendLog("Enter ESP32 IP first");
      return;
    }
    if (wsStatus === "connecting" || wsStatus === "connected") return;
    try {
      setWsStatus("connecting");
      appendLog(`Connecting to ws://${espIp}:81 ...`);
      const socket = new WebSocket(`ws://${espIp}:81`);
      socket.onopen = () => {
        setWs(socket);
        setWsStatus("connected");
        appendLog(`WS connected to ${espIp}:81`);
        triggerToast("Connected to device", "success");
      };
      socket.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === "status") {
            appendLog(`STATUS active=${data.patternActive} step=${data.currentStep}/${data.totalSteps}`);
          } else if (data.type === "log") {
            appendLog(data.msg);
          } else {
            appendLog(`RX: ${ev.data}`);
          }
        } catch (e) {
          appendLog(`RX(raw): ${ev.data}`);
        }
      };
      socket.onerror = (e) => {
        appendLog("WS error");
        triggerToast("Connection error", "error");
      };
      socket.onclose = () => {
        setWs(null);
        const wasConnecting = wsStatus === "connecting";
        setWsStatus("disconnected");
        appendLog("WS closed");
        triggerToast(wasConnecting ? "Connection failed" : "Disconnected", wasConnecting ? "error" : "warning");
      };
    } catch (e) {
      setWsStatus("disconnected");
      appendLog(`WS connect failed: ${e?.message || e}`);
      triggerToast("Connection failed", "error");
    }
  };

  const disconnectWs = () => {
    try { ws?.close(); } catch (_) { }
    setWs(null);
    setWsStatus("disconnected");
    triggerToast("Disconnected", "warning");
  };

  const sendWs = (obj) => {
    if (!ws || ws.readyState !== 1) {
      appendLog("WS not connected");
      return false;
    }
    const s = JSON.stringify(obj);
    ws.send(s);
    appendLog(`TX: ${s}`);
    return true;
  };

  const sendStart = () => sendWs({ type: "control", cmd: "start" });

  const sendStop = () => {
    // Stop clear loop if running
    if (clearLoopRef.current) {
      clearInterval(clearLoopRef.current);
      clearLoopRef.current = null;
      appendLog("Clear loop stopped");
    }
    return sendWs({ type: "control", cmd: "stop" });
  };

  // Clear pattern: sends a single step with ch0=0 (no droplets) and loops until stop
  // Uses current calibration ch1 value for consistency
  const sendClear = () => {
    const clearSteps = [{
      ch0: 0,
      ch1: calibrationParams.ch1 ?? 90,
      duration: 1500
    }];

    // Stop any existing clear loop first
    if (clearLoopRef.current) {
      clearInterval(clearLoopRef.current);
      clearLoopRef.current = null;
    }

    // Function to send and start clear pattern
    const executeClearCycle = () => {
      appendLog(`Sending clear pattern: ch0=0, ch1=${clearSteps[0].ch1}, duration=1500ms`);
      if (!sendWs({ type: "pattern", steps: clearSteps })) {
        return false;
      }
      // Small delay then start
      setTimeout(() => {
        sendWs({ type: "control", cmd: "start" });
      }, 50);
      return true;
    };

    // Execute first cycle immediately
    if (!executeClearCycle()) {
      return false;
    }

    // Set up loop to repeat every 1600ms (pattern duration + buffer)
    appendLog("Clear loop started - press Stop to end");
    clearLoopRef.current = setInterval(() => {
      executeClearCycle();
    }, 1600);

    return true;
  };

  const sendPatternAndStart = async () => {
    appendLog("Starting pattern execution sequence...");

    // 1. Clear buffer
    if (!sendClear()) return;
    await new Promise(resolve => setTimeout(resolve, 100)); // Wait 100ms

    // 2. Send pattern
    if (!sendPattern()) return;
    await new Promise(resolve => setTimeout(resolve, 200)); // Wait 200ms

    // 3. Start execution
    if (sendStart()) {
      appendLog("Pattern execution started!");
    }
  };
  const sendPattern = () => {
    // If Display View mode and has display segments, use them
    if (viewMode === 'display' && displaySegments.length > 0) {
      return sendDisplayPattern();
    }

    // If manual exists, prefer manual; else send Canvas-derived pattern
    if (useManualSchedule && manualSegments.length > 0) {
      const steps = segmentsToEHDSteps(manualSegments, calibrationParams.feedSpeed, 50, calibrationParams, manualTubeLengthCm);
      if (steps.length === 0) {
        appendLog("No valid segments to send");
        return false;
      }
      appendLog(`Sending ${steps.length} steps from ${manualSegments.length} segments`);
      return sendWs({ type: "pattern", steps });
    }

    // Canvas-derived path/content required
    if (!imgData) {
      triggerToast("Please add content (image or text)", "warning");
      appendLog("No content for Canvas schedule");
      return false;
    }
    if (!points || points.length < 2) {
      triggerToast("Please create a path", "warning");
      appendLog("No path for Canvas schedule");
      return false;
    }

    // Build segments from consecutive control points
    // Use pathSegmentLengths if available, otherwise default to 10cm per segment
    const segmentLengths = pathSegmentLengths.length === points.length - 1 ? pathSegmentLengths : 10;
    const { segments: canvasSegments, tubeLengthCm } = buildSegmentsFromPointsLinear(points, imgData, segmentLengths, 160);
    if (!canvasSegments || canvasSegments.length === 0) {
      appendLog("Canvas-derived segments are empty");
      triggerToast("No segments from path", "error");
      return false;
    }

    const steps = segmentsToEHDSteps(canvasSegments, calibrationParams.feedSpeed, 50, calibrationParams, tubeLengthCm);
    if (steps.length === 0) {
      appendLog("Canvas-derived steps are empty");
      return false;
    }
    appendLog(`Sending ${steps.length} steps from Canvas-derived ${canvasSegments.length} segments (tube ${tubeLengthCm}cm)`);
    return sendWs({ type: "pattern", steps });
  };

  // Convert display segments directly to EHD steps (ch0, ch1 already set)
  const displaySegmentsToEHDSteps = (segments, maxSteps = 50) => {
    // Get ch1 from calibration
    const ch1Value = calibrationParams.ch1 ?? 70;

    if (!segments || segments.length === 0) {
      return [{
        ch0: 0,
        ch1: ch1Value,
        duration: 1500
      }];
    }

    // Sort segments by start position
    const sortedSegments = [...segments].sort((a, b) => a.startCm - b.startCm);
    const steps = [];
    let currentPos = 0;

    for (let i = 0; i < sortedSegments.length && steps.length < maxSteps; i++) {
      const seg = sortedSegments[i];

      // Add gap step if there's a gap before this segment
      if (seg.startCm > currentPos) {
        const gapLengthCm = seg.startCm - currentPos;
        const gapDurationMs = Math.round((gapLengthCm * 10 / calibrationParams.feedSpeed) * 1000);
        steps.push({
          ch0: 0,
          ch1: ch1Value,
          duration: Math.max(1000, gapDurationMs)
        });
      }

      // Add segment step with direct ch0, ch1 values
      steps.push({
        ch0: clamp(Math.round(seg.ch0), 0, 100),
        ch1: clamp(Math.round(seg.ch1), 0, 100),
        duration: Math.max(1000, Math.round(seg.duration))
      });

      currentPos = seg.endCm;
    }

    // Add final gap if there's space after the last segment
    if (currentPos < displayTubeLengthCm) {
      const gapLengthCm = displayTubeLengthCm - currentPos;
      const gapDurationMs = Math.round((gapLengthCm * 10 / calibrationParams.feedSpeed) * 1000);
      steps.push({
        ch0: 0,
        ch1: ch1Value,
        duration: Math.max(1000, gapDurationMs)
      });
    }

    return steps;
  };

  // Send Display View pattern to device
  const sendDisplayPattern = () => {
    if (displaySegments.length === 0) {
      appendLog("Cannot send: no display segments");
      triggerToast("No segments to send", "error");
      return false;
    }

    const steps = displaySegmentsToEHDSteps(displaySegments, 50);
    if (steps.length === 0) {
      appendLog("Display-derived steps are empty");
      return false;
    }
    appendLog(`Sending ${steps.length} steps from Display View ${displaySegments.length} segments (tube ${displayTubeLengthCm}cm)`);
    return sendWs({ type: "pattern", steps });
  };

  // Send imported pattern steps to device
  const sendImportedPattern = () => {
    if (!importedSteps || importedSteps.length === 0) {
      appendLog("No imported steps to send");
      triggerToast("No imported pattern", "warning");
      return false;
    }
    appendLog(`Sending imported ${importedSteps.length} steps`);
    return sendWs({ type: "pattern", steps: importedSteps });
  };

  // Manual schedule editor states
  const [useManualSchedule, setUseManualSchedule] = useState(true);
  const [manualTubeLengthCm, setManualTubeLengthCm] = useState(10); // cm単位
  const [manualEditorZoom, setManualEditorZoom] = useState(1); // 1x .. 5x
  const [manualSegments, setManualSegments] = useState([]); // { startCm, endCm, densityLevel }
  const [manualSelectedIdx, setManualSelectedIdx] = useState(-1);
  const [manualDraggingIdx, setManualDraggingIdx] = useState(-1);
  const [manualDraggingHandle, setManualDraggingHandle] = useState(null); // 'start' | 'end' | null
  const [snapToGrid, setSnapToGrid] = useState(true); // 1cm刻みスナップ
  const [isEditingNumeric, setIsEditingNumeric] = useState(false); // 数値入力中フラグ
  const [editingManualTubeLength, setEditingManualTubeLength] = useState(null); // Temporary string value for editing
  const [editingSegmentValues, setEditingSegmentValues] = useState({}); // Temporary values for editing segments { idx: { startCm?: string, endCm?: string } }
  const [editingCalibrationParams, setEditingCalibrationParams] = useState({}); // Temporary values for editing calibration params

  // Calibration states
  const [showCalibration, setShowCalibration] = useState(false);
  const [calibrationParams, setCalibrationParams] = useState({
    denseCh0: DENSE_PARAMS.ch0,
    denseDuration: DENSE_PARAMS.duration_base,
    denseResistance: DENSE_PARAMS.resistance_factor,
    sparseCh0: SPARSE_PARAMS.ch0,
    sparseDuration: SPARSE_PARAMS.duration_base,
    sparseResistance: SPARSE_PARAMS.resistance_factor,
    ch1: DENSE_PARAMS.ch1,
    feedSpeed: feedSpeed
  });

  // Display View: segment editing with direct ch0/ch1 control
  const [displaySegments, setDisplaySegments] = useState([]); // Array<{ startCm, endCm, ch0, ch1, duration }>
  const [displaySelectedIdx, setDisplaySelectedIdx] = useState(-1);
  const [displayTubeLengthCm, setDisplayTubeLengthCm] = useState(30);
  const [displayEditorZoom, setDisplayEditorZoom] = useState(1);
  const [displayDraggingIdx, setDisplayDraggingIdx] = useState(-1);
  const [displayDraggingHandle, setDisplayDraggingHandle] = useState(null); // 'start' | 'end' | null
  const [editingDisplaySegmentValues, setEditingDisplaySegmentValues] = useState({}); // Temporary values for editing

  // Update canvas size when physical units change
  useEffect(() => {
    const newCanvasW = Math.round(mmToPx(physicalUnits.canvasWidthMm, mmPerPixel));
    const newCanvasH = Math.round(mmToPx(physicalUnits.canvasHeightMm, mmPerPixel));
    setCanvasW(newCanvasW);
    setCanvasH(newCanvasH);
  }, [physicalUnits.canvasWidthMm, physicalUnits.canvasHeightMm, mmPerPixel]);

  // Auto-calculate segment lengths when points change
  useEffect(() => {
    if (points.length < 2) {
      setPathSegmentLengths([]);
      return;
    }

    const numSegments = points.length - 1;
    // If pathSegmentLengths is empty or length doesn't match, initialize with equal distribution
    if (pathSegmentLengths.length !== numSegments) {
      let lengthPerSegment = canvasTubeLengthCm / numSegments;
      // Always round to 1cm increments
      lengthPerSegment = Math.round(lengthPerSegment);
      // Ensure minimum 1cm per segment
      lengthPerSegment = Math.max(1, lengthPerSegment);
      setPathSegmentLengths(Array(numSegments).fill(lengthPerSegment));
    }
  }, [points.length, canvasTubeLengthCm]);

  // Auto-generate display segments from Content Editor pattern
  useEffect(() => {
    if (viewMode !== 'display' || !imgData || points.length < 2) {
      // Clear display segments if not in display mode or no content/path
      if (displaySegments.length > 0) {
        setDisplaySegments([]);
        setDisplaySelectedIdx(-1);
      }
      return;
    }

    // Build segments from path
    const segmentLengths = pathSegmentLengths.length === points.length - 1 ? pathSegmentLengths : 10;
    const { segments: canvasSegments, tubeLengthCm } = buildSegmentsFromPointsLinear(points, imgData, segmentLengths, 160);

    if (!canvasSegments || canvasSegments.length === 0) {
      setDisplaySegments([]);
      setDisplaySelectedIdx(-1);
      return;
    }

    // Convert segments to display segments with ch0, ch1 directly
    // Threshold for "no content" detection: if avgIntensity < 0.1, treat as no content
    const noContentThreshold = 0.1;

    const newDisplaySegments = canvasSegments.map(seg => {
      const ehdParams = densityLevelToEHDParams(seg.densityLevel, calibrationParams);
      const segmentLengthMm = (seg.endCm - seg.startCm) * 10; // cm to mm
      const durationMs = Math.round((segmentLengthMm / calibrationParams.feedSpeed) * 1000);

      // If avgIntensity is below threshold, this segment has no content overlap
      // Set ch0 = 0, only output ch1
      const hasContent = (seg.avgIntensity !== undefined) ? seg.avgIntensity >= noContentThreshold : true;

      return {
        startCm: seg.startCm,
        endCm: seg.endCm,
        ch0: hasContent ? clamp(ehdParams.ch0, 0, 100) : 0,
        ch1: clamp(ehdParams.ch1, 0, 100),
        duration: Math.max(1000, durationMs),
        hasContent // Store for visual feedback
      };
    });

    setDisplaySegments(newDisplaySegments);
    setDisplayTubeLengthCm(tubeLengthCm);

    // Clear selection if selected segment no longer exists
    if (displaySelectedIdx >= newDisplaySegments.length) {
      setDisplaySelectedIdx(-1);
    }
  }, [viewMode, points, imgData, pathSegmentLengths, canvasTubeLengthCm, calibrationParams]);

  // Derived
  const minSpacingPx = minSpacingMm / mmPerPixel;
  const widthMinPx = widthMinMm / mmPerPixel;
  const widthMaxPx = widthMaxMm / mmPerPixel;

  // Signals & drops
  const [fSignal, setFSignal] = useState([]); // target along s
  const [gSignal, setGSignal] = useState([]); // synthesized signal (normalized)
  const [dropSchedule, setDropSchedule] = useState([]); // array of {s_px, s_mm, t_ms, width_mm, amplitude}
  const [resampledPath, setResampledPath] = useState([]);

  // ----------------- Image/Text drawing to offscreen -----------------
  useEffect(() => {
    // Prepare an offscreen canvas to hold the target image/text
    const canvas = offscreenRef.current;
    if (!canvas) return;
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    // Clear white background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw content objects (PowerPoint-like system) with grayscale conversion
    contentObjects.forEach(obj => {
      if (obj.type === 'image') {
        // For images, apply grayscale filter during drawing
        ctx.save();
        ctx.filter = 'grayscale(100%)';
        drawContentObject(ctx, obj, false, null);
        ctx.restore();
      } else {
        // For other objects, draw normally (will be converted to grayscale later)
        drawContentObject(ctx, obj, false, null);
      }
    });

    // Legacy support for text/image (if no objects exist)
    if (contentObjects.length === 0) {
      if (useText) {
        // Draw text centered in black (will be converted to grayscale)
        ctx.fillStyle = "#000000";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `${textSize}px Inter, ui-sans-serif, system-ui`;

        // Apply position offset
        const centerX = canvas.width / 2 + contentPosition.x;
        const centerY = canvas.height / 2 + contentPosition.y;
        ctx.fillText(textInput, centerX, centerY);
      } else if (imgObj) {
        const { width, height } = imgObj;
        // Fit image into canvas keeping aspect
        const scale = Math.min(canvas.width / width, canvas.height / height);
        const w = width * scale;
        const h = height * scale;

        // Apply position offset
        const x = (canvas.width - w) / 2 + contentPosition.x;
        const y = (canvas.height - h) / 2 + contentPosition.y;
        ctx.drawImage(imgObj, x, y, w, h);
      }
    }

    // Convert to grayscale for droplet intensity calculation
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;

    // Convert to grayscale with brightness and contrast adjustment
    for (let i = 0; i < data.length; i += 4) {
      const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;

      // Apply contrast and brightness
      let adjustedGray = gray;
      adjustedGray = (adjustedGray - 128) * contentContrast + 128; // Apply contrast
      adjustedGray = adjustedGray * contentBrightness; // Apply brightness
      adjustedGray = Math.max(0, Math.min(255, adjustedGray)); // Clamp to valid range

      data[i] = adjustedGray;     // Red
      data[i + 1] = adjustedGray; // Green
      data[i + 2] = adjustedGray; // Blue
      // Alpha channel remains unchanged
    }

    ctx.putImageData(imageData, 0, 0);
    setImgData(imageData);

    // Debug logging
    console.log('imgData regenerated:', {
      contentObjectsLength: contentObjects.length,
      canvasW,
      canvasH,
      imageDataWidth: imageData.width,
      imageDataHeight: imageData.height
    });
  }, [useText, textInput, textSize, imgObj, canvasW, canvasH, contentPosition, contentBrightness, contentContrast, contentObjects]);

  // ----------------- Manual schedule -> dropSchedule integration -----------------
  useEffect(() => {
    if (!useManualSchedule) return;
    const sorted = [...manualSegments].sort((a, b) => a.startCm - b.startCm);
    const mapped = sorted.map((seg) => {
      const startMm = clamp(seg.startCm * 10, 0, Math.max(0, manualTubeLengthCm * 10));
      const endMm = clamp(seg.endCm * 10, startMm, Math.max(0, manualTubeLengthCm * 10));
      const s_mm = (startMm + endMm) / 2; // 区間の中央
      const s_px = s_mm / mmPerPixel;
      const width_mm = endMm - startMm; // 区間の長さ
      const amplitude = clamp(seg.densityLevel / 10, 0, 1); // 濃度レベル1-10を0-1に正規化
      const t_ms = (s_mm / feedSpeed) * 1000;
      return { s_px, s_mm, t_ms, width_mm, amplitude };
    });
    setDropSchedule(mapped);
  }, [useManualSchedule, manualSegments, manualTubeLengthCm, mmPerPixel, feedSpeed]);

  // ----------------- Manual schedule editor drawing -----------------
  useEffect(() => {
    const canvas = manualEditorRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;

    const pxPerCm = 40 * manualEditorZoom; // 1cm = 40px (ズーム適用)
    const axisWidth = Math.max(800, Math.ceil(manualTubeLengthCm * pxPerCm));
    const axisHeight = 120; // 高さを増やしてチューブらしく

    canvas.width = Math.floor(axisWidth * dpr);
    canvas.height = Math.floor(axisHeight * dpr);
    canvas.style.width = axisWidth + 'px';
    canvas.style.height = axisHeight + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 背景
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, axisWidth, axisHeight);

    // 1cmグリッド線
    ctx.strokeStyle = '#333333';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.3;
    for (let cm = 0; cm <= manualTubeLengthCm; cm++) {
      const x = Math.round(cm * pxPerCm);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, axisHeight);
      ctx.stroke();
    }

    // チューブ本体（太い線）
    const tubeY = axisHeight / 2;
    const tubeRadius = 8;
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = tubeRadius * 2;
    ctx.beginPath();
    ctx.moveTo(0, tubeY);
    ctx.lineTo(axisWidth, tubeY);
    ctx.stroke();

    // チューブの内側（薄い線）
    ctx.strokeStyle = '#000000';
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = tubeRadius * 2 - 4;
    ctx.beginPath();
    ctx.moveTo(0, tubeY);
    ctx.lineTo(axisWidth, tubeY);
    ctx.stroke();

    // 1cm刻みの目盛りとラベル
    ctx.fillStyle = '#ffffff';
    ctx.font = '10px monospace';
    for (let cm = 0; cm <= manualTubeLengthCm; cm++) {
      const x = Math.round(cm * pxPerCm);
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(x, tubeY - 20);
      ctx.lineTo(x, tubeY + 20);
      ctx.stroke();
      ctx.globalAlpha = 0.9;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${cm}cm`, x, tubeY + 25);
    }

    // 区間の描画（チューブ上に重ねる）
    manualSegments.forEach((seg, i) => {
      const startX = clamp(seg.startCm, 0, manualTubeLengthCm) * pxPerCm;
      const endX = clamp(seg.endCm, seg.startCm, manualTubeLengthCm) * pxPerCm;
      const width = endX - startX;

      const isSel = i === manualSelectedIdx;

      // 濃度レベルに応じた色（1=薄い青、10=濃い青）
      const densityRatio = (seg.densityLevel - 1) / 9; // 0-1に正規化
      const r = Math.round(lerp(100, 20, densityRatio));
      const g = Math.round(lerp(150, 50, densityRatio));
      const b = Math.round(lerp(255, 100, densityRatio));

      // 区間バー（チューブ上に重ねる）
      const barHeight = tubeRadius * 2;
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${isSel ? 0.9 : 0.7})`;
      ctx.fillRect(startX, tubeY - tubeRadius, width, barHeight);

      // 境界線
      ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(255,255,255,0.6)';
      ctx.lineWidth = isSel ? 3 : 2;
      ctx.strokeRect(startX, tubeY - tubeRadius, width, barHeight);

      // 濃度レベル表示
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`L${seg.densityLevel}`, startX + width / 2, tubeY);

      // 選択時はハンドルを表示
      if (isSel) {
        // 開始ハンドル
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(startX - 3, tubeY - tubeRadius - 5, 6, 10);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(startX - 3, tubeY - tubeRadius - 5, 6, 10);

        // 終了ハンドル
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(endX - 3, tubeY - tubeRadius - 5, 6, 10);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(endX - 3, tubeY - tubeRadius - 5, 6, 10);
      }
    });
  }, [manualSegments, manualSelectedIdx, manualTubeLengthCm, manualEditorZoom]);

  // ----------------- Display View segment editor drawing -----------------
  useEffect(() => {
    const canvas = displayEditorRef.current;
    if (!canvas || viewMode !== 'display') return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;

    const pxPerCm = 40 * displayEditorZoom; // 1cm = 40px (ズーム適用)
    const axisWidth = Math.max(800, Math.ceil(displayTubeLengthCm * pxPerCm));
    const axisHeight = 120;

    canvas.width = Math.floor(axisWidth * dpr);
    canvas.height = Math.floor(axisHeight * dpr);
    canvas.style.width = axisWidth + 'px';
    canvas.style.height = axisHeight + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 背景
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, axisWidth, axisHeight);

    // 1cmグリッド線
    ctx.strokeStyle = '#333333';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.3;
    for (let cm = 0; cm <= displayTubeLengthCm; cm++) {
      const x = Math.round(cm * pxPerCm);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, axisHeight);
      ctx.stroke();
    }

    // チューブ本体（太い線）
    const tubeY = axisHeight / 2;
    const tubeRadius = 8;
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = tubeRadius * 2;
    ctx.beginPath();
    ctx.moveTo(0, tubeY);
    ctx.lineTo(axisWidth, tubeY);
    ctx.stroke();

    // チューブの内側（薄い線）
    ctx.strokeStyle = '#000000';
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = tubeRadius * 2 - 4;
    ctx.beginPath();
    ctx.moveTo(0, tubeY);
    ctx.lineTo(axisWidth, tubeY);
    ctx.stroke();

    // 1cm刻みの目盛りとラベル
    ctx.fillStyle = '#ffffff';
    ctx.font = '10px monospace';
    for (let cm = 0; cm <= displayTubeLengthCm; cm++) {
      const x = Math.round(cm * pxPerCm);
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(x, tubeY - 20);
      ctx.lineTo(x, tubeY + 20);
      ctx.stroke();
      ctx.globalAlpha = 0.9;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(`${cm}cm`, x, tubeY + 25);
    }

    // 区間の描画（チューブ上に重ねる）
    displaySegments.forEach((seg, i) => {
      const startX = clamp(seg.startCm, 0, displayTubeLengthCm) * pxPerCm;
      const endX = clamp(seg.endCm, seg.startCm, displayTubeLengthCm) * pxPerCm;
      const width = endX - startX;

      const isSel = i === displaySelectedIdx;

      // ch0の値に応じた色（0=薄い青、100=濃い青）
      const ch0Ratio = seg.ch0 / 100; // 0-1に正規化
      const r = Math.round(lerp(100, 20, ch0Ratio));
      const g = Math.round(lerp(150, 50, ch0Ratio));
      const b = Math.round(lerp(255, 100, ch0Ratio));

      // 区間バー（チューブ上に重ねる）
      const barHeight = tubeRadius * 2;
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${isSel ? 0.9 : 0.7})`;
      ctx.fillRect(startX, tubeY - tubeRadius, width, barHeight);

      // 境界線
      ctx.strokeStyle = isSel ? '#ffffff' : 'rgba(255,255,255,0.6)';
      ctx.lineWidth = isSel ? 3 : 2;
      ctx.strokeRect(startX, tubeY - tubeRadius, width, barHeight);

      // ch0/ch1表示
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 8px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`C0:${seg.ch0}`, startX + width / 2, tubeY - 4);
      ctx.fillText(`C1:${seg.ch1}`, startX + width / 2, tubeY + 4);

      // 選択時はハンドルを表示
      if (isSel) {
        // 開始ハンドル
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(startX - 3, tubeY - tubeRadius - 5, 6, 10);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(startX - 3, tubeY - tubeRadius - 5, 6, 10);

        // 終了ハンドル
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(endX - 3, tubeY - tubeRadius - 5, 6, 10);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1;
        ctx.strokeRect(endX - 3, tubeY - tubeRadius - 5, 6, 10);
      }
    });
  }, [displaySegments, displaySelectedIdx, displayTubeLengthCm, displayEditorZoom, viewMode]);

  // Manual editor pointer handlers
  const hitTestManualSegment = (mx, my) => {
    const canvas = manualEditorRef.current;
    if (!canvas) return { segmentIdx: -1, handle: null };
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pxPerCm = 40 * manualEditorZoom;
    const x = (mx - rect.left) * ((canvas.width / dpr) / rect.width);
    const y = (my - rect.top) * ((canvas.height / dpr) / rect.height);
    const tubeY = 120 / 2; // axisHeight / 2
    const tubeRadius = 8;
    const handleSize = 6;
    const tolerance = 10; // クリック許容範囲

    for (let i = manualSegments.length - 1; i >= 0; i--) {
      const seg = manualSegments[i];
      const startX = clamp(seg.startCm, 0, manualTubeLengthCm) * pxPerCm;
      const endX = clamp(seg.endCm, seg.startCm, manualTubeLengthCm) * pxPerCm;

      // ハンドルのヒットテスト（選択されている区間のみ）
      if (i === manualSelectedIdx) {
        // 開始ハンドル
        if (x >= startX - handleSize / 2 - tolerance && x <= startX + handleSize / 2 + tolerance &&
          y >= tubeY - tubeRadius - 5 - tolerance && y <= tubeY - tubeRadius - 5 + 10 + tolerance) {
          return { segmentIdx: i, handle: 'start' };
        }
        // 終了ハンドル
        if (x >= endX - handleSize / 2 - tolerance && x <= endX + handleSize / 2 + tolerance &&
          y >= tubeY - tubeRadius - 5 - tolerance && y <= tubeY - tubeRadius - 5 + 10 + tolerance) {
          return { segmentIdx: i, handle: 'end' };
        }
      }

      // 区間内のクリックを検出
      if (x >= startX - tolerance && x <= endX + tolerance &&
        y >= tubeY - tubeRadius - tolerance && y <= tubeY + tubeRadius + tolerance) {
        return { segmentIdx: i, handle: null };
      }
    }
    return { segmentIdx: -1, handle: null };
  };

  const onManualPointerDown = (e) => {
    const hit = hitTestManualSegment(e.clientX, e.clientY);

    if (hit.segmentIdx >= 0) {
      setManualSelectedIdx(hit.segmentIdx);

      if (hit.handle) {
        // ハンドルをドラッグ開始
        setManualDraggingIdx(hit.segmentIdx);
        setManualDraggingHandle(hit.handle);
      } else {
        // 区間全体をドラッグ開始
        setManualDraggingIdx(hit.segmentIdx);
        setManualDraggingHandle(null);
      }
      return;
    }

    // 新しい区間を追加
    const canvas = manualEditorRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pxPerCm = 40 * manualEditorZoom;
    const x = (e.clientX - rect.left) * ((canvas.width / dpr) / rect.width);
    let preferredStart = clamp(x / pxPerCm, 0, manualTubeLengthCm);
    const preferredLength = 1; // デフォルト1cm長

    // スナップ機能適用
    if (snapToGrid) {
      preferredStart = Math.round(preferredStart);
    }

    // 重複しない位置を見つける
    const availablePosition = findNextAvailablePosition(
      manualSegments,
      preferredStart,
      preferredLength,
      manualTubeLengthCm
    );

    if (availablePosition) {
      const newSegment = {
        startCm: availablePosition.startCm,
        endCm: availablePosition.endCm,
        densityLevel: 5
      };
      setManualSegments((arr) => [...arr, newSegment]);
      setManualSelectedIdx(manualSegments.length);
      setManualDraggingIdx(manualSegments.length);
      setManualDraggingHandle(null);
    }
  };

  const onManualPointerMove = (e) => {
    if (manualDraggingIdx < 0) return;
    const canvas = manualEditorRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pxPerCm = 40 * manualEditorZoom;
    const x = (e.clientX - rect.left) * ((canvas.width / dpr) / rect.width);
    let newPosition = clamp(x / pxPerCm, 0, manualTubeLengthCm);

    // スナップ機能適用
    if (snapToGrid) {
      newPosition = Math.round(newPosition);
    }

    const currentSegment = manualSegments[manualDraggingIdx];
    const minGap = snapToGrid ? 1 : 0.1;

    setManualSegments((arr) => arr.map((seg, i) => {
      if (i !== manualDraggingIdx) return seg;

      if (manualDraggingHandle === 'start') {
        // 開始ハンドルをドラッグ
        const newStartCm = Math.min(newPosition, seg.endCm - minGap);
        const newSegment = { ...seg, startCm: newStartCm };

        // 他の区間と重複しないかチェック
        const hasOverlap = arr.some((otherSeg, otherIdx) =>
          otherIdx !== i && segmentsOverlap(newSegment, otherSeg)
        );

        if (!hasOverlap) {
          return newSegment;
        }
        return seg; // 重複する場合は変更しない
      } else if (manualDraggingHandle === 'end') {
        // 終了ハンドルをドラッグ
        const maxEnd = manualTubeLengthCm;
        const newEndCm = Math.min(
          Math.max(newPosition, seg.startCm + minGap),
          maxEnd
        );
        const newSegment = { ...seg, endCm: newEndCm };

        // 他の区間と重複しないかチェック
        const hasOverlap = arr.some((otherSeg, otherIdx) =>
          otherIdx !== i && segmentsOverlap(newSegment, otherSeg)
        );

        if (!hasOverlap) {
          return newSegment;
        }
        return seg; // 重複する場合は変更しない
      } else {
        // 区間全体をドラッグ
        const lengthCm = seg.endCm - seg.startCm;
        const newStartCm = Math.min(newPosition, manualTubeLengthCm - lengthCm);
        const newEndCm = newStartCm + lengthCm;
        const newSegment = { ...seg, startCm: newStartCm, endCm: newEndCm };

        // 他の区間と重複しないかチェック
        const hasOverlap = arr.some((otherSeg, otherIdx) =>
          otherIdx !== i && segmentsOverlap(newSegment, otherSeg)
        );

        if (!hasOverlap) {
          return newSegment;
        }
        return seg; // 重複する場合は変更しない
      }
    }));
  };

  const onManualPointerUp = () => {
    setManualDraggingIdx(-1);
    setManualDraggingHandle(null);
  };

  const onManualContextMenu = (e) => {
    e.preventDefault();
    const hit = hitTestManualSegment(e.clientX, e.clientY);
    if (hit.segmentIdx >= 0) {
      setManualSegments((arr) => arr.filter((_, i) => i !== hit.segmentIdx));
      setManualSelectedIdx(-1);
      setManualDraggingIdx(-1);
      setManualDraggingHandle(null);
    }
  };

  // Display editor pointer handlers
  const hitTestDisplaySegment = (mx, my) => {
    const canvas = displayEditorRef.current;
    if (!canvas) return { segmentIdx: -1, handle: null };
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pxPerCm = 40 * displayEditorZoom;
    const x = (mx - rect.left) * ((canvas.width / dpr) / rect.width);
    const y = (my - rect.top) * ((canvas.height / dpr) / rect.height);
    const tubeY = 120 / 2;
    const tubeRadius = 8;
    const handleSize = 6;
    const tolerance = 10;

    for (let i = displaySegments.length - 1; i >= 0; i--) {
      const seg = displaySegments[i];
      const startX = clamp(seg.startCm, 0, displayTubeLengthCm) * pxPerCm;
      const endX = clamp(seg.endCm, seg.startCm, displayTubeLengthCm) * pxPerCm;

      // ハンドルのヒットテスト（選択されている区間のみ）
      if (i === displaySelectedIdx) {
        // 開始ハンドル
        if (x >= startX - handleSize / 2 - tolerance && x <= startX + handleSize / 2 + tolerance &&
          y >= tubeY - tubeRadius - 5 - tolerance && y <= tubeY - tubeRadius - 5 + 10 + tolerance) {
          return { segmentIdx: i, handle: 'start' };
        }
        // 終了ハンドル
        if (x >= endX - handleSize / 2 - tolerance && x <= endX + handleSize / 2 + tolerance &&
          y >= tubeY - tubeRadius - 5 - tolerance && y <= tubeY - tubeRadius - 5 + 10 + tolerance) {
          return { segmentIdx: i, handle: 'end' };
        }
      }

      // 区間内のクリックを検出
      if (x >= startX - tolerance && x <= endX + tolerance &&
        y >= tubeY - tubeRadius - tolerance && y <= tubeY + tubeRadius + tolerance) {
        return { segmentIdx: i, handle: null };
      }
    }
    return { segmentIdx: -1, handle: null };
  };

  const onDisplayPointerDown = (e) => {
    const hit = hitTestDisplaySegment(e.clientX, e.clientY);

    if (hit.segmentIdx >= 0) {
      setDisplaySelectedIdx(hit.segmentIdx);

      if (hit.handle) {
        setDisplayDraggingIdx(hit.segmentIdx);
        setDisplayDraggingHandle(hit.handle);
      } else {
        setDisplayDraggingIdx(hit.segmentIdx);
        setDisplayDraggingHandle(null);
      }
      return;
    }

    // クリックがセグメント外なら選択解除
    setDisplaySelectedIdx(-1);
  };

  const onDisplayPointerMove = (e) => {
    if (displayDraggingIdx < 0) return;
    const canvas = displayEditorRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const pxPerCm = 40 * displayEditorZoom;
    const x = (e.clientX - rect.left) * ((canvas.width / dpr) / rect.width);
    let newPosition = clamp(x / pxPerCm, 0, displayTubeLengthCm);

    // 1cm刻みにスナップ
    newPosition = Math.round(newPosition);

    const currentSegment = displaySegments[displayDraggingIdx];
    const minGap = 1;

    setDisplaySegments((arr) => arr.map((seg, i) => {
      if (i !== displayDraggingIdx) return seg;

      if (displayDraggingHandle === 'start') {
        const newStartCm = Math.min(newPosition, seg.endCm - minGap);
        return { ...seg, startCm: newStartCm };
      } else if (displayDraggingHandle === 'end') {
        const maxEnd = displayTubeLengthCm;
        const newEndCm = Math.min(
          Math.max(newPosition, seg.startCm + minGap),
          maxEnd
        );
        return { ...seg, endCm: newEndCm };
      } else {
        // 区間全体をドラッグ
        const lengthCm = seg.endCm - seg.startCm;
        const newStartCm = Math.min(newPosition, displayTubeLengthCm - lengthCm);
        const newEndCm = newStartCm + lengthCm;
        return { ...seg, startCm: newStartCm, endCm: newEndCm };
      }
    }));
  };

  // Global pointer event handlers for Display View dragging
  useEffect(() => {
    if (displayDraggingIdx < 0) return;

    const handlePointerMove = (e) => {
      if (displayDraggingIdx < 0) return;
      const canvas = displayEditorRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const pxPerCm = 40 * displayEditorZoom;
      const x = (e.clientX - rect.left) * ((canvas.width / dpr) / rect.width);
      let newPosition = clamp(x / pxPerCm, 0, displayTubeLengthCm);

      // 1cm刻みにスナップ
      newPosition = Math.round(newPosition);

      const minGap = 1;

      setDisplaySegments((arr) => arr.map((seg, i) => {
        if (i !== displayDraggingIdx) return seg;

        if (displayDraggingHandle === 'start') {
          const newStartCm = Math.min(newPosition, seg.endCm - minGap);
          return { ...seg, startCm: newStartCm };
        } else if (displayDraggingHandle === 'end') {
          const maxEnd = displayTubeLengthCm;
          const newEndCm = Math.min(
            Math.max(newPosition, seg.startCm + minGap),
            maxEnd
          );
          return { ...seg, endCm: newEndCm };
        } else {
          // 区間全体をドラッグ
          const lengthCm = seg.endCm - seg.startCm;
          const newStartCm = Math.min(newPosition, displayTubeLengthCm - lengthCm);
          const newEndCm = newStartCm + lengthCm;
          return { ...seg, startCm: newStartCm, endCm: newEndCm };
        }
      }));
    };

    const handlePointerUp = () => {
      setDisplayDraggingIdx(-1);
      setDisplayDraggingHandle(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [displayDraggingIdx, displayDraggingHandle, displayTubeLengthCm, displayEditorZoom]);

  const onDisplayPointerUp = () => {
    setDisplayDraggingIdx(-1);
    setDisplayDraggingHandle(null);
  };

  const onDisplayContextMenu = (e) => {
    e.preventDefault();
    const hit = hitTestDisplaySegment(e.clientX, e.clientY);
    if (hit.segmentIdx >= 0) {
      setDisplaySegments((arr) => arr.filter((_, i) => i !== hit.segmentIdx));
      setDisplaySelectedIdx(-1);
      setDisplayDraggingIdx(-1);
      setDisplayDraggingHandle(null);
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      // 数値入力フィールド内または数値入力中ではDeleteキーを無視
      if (e.target.type === 'number' || isEditingNumeric) {
        return;
      }

      if (manualSelectedIdx >= 0 && (e.key === 'Delete' || e.key === 'Backspace')) {
        setManualSegments((arr) => arr.filter((_, i) => i !== manualSelectedIdx));
        setManualSelectedIdx(-1);
        setManualDraggingIdx(-1);
        setManualDraggingHandle(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [manualSelectedIdx, isEditingNumeric]);

  // ----------------- Path sampling & signal synthesis -----------------
  const recompute = () => {
    console.log('recompute called:', {
      hasImgData: !!imgData,
      pointsLength: points.length,
      contentObjectsLength: contentObjects.length
    });

    if (!imgData || points.length < 2) {
      // Clear signals and drops when no content or path
      console.log('recompute: clearing signals - no imgData or points');
      setFSignal([]);
      setGSignal([]);
      // 手動スケジュール使用時は dropSchedule をクリアしない
      if (!useManualSchedule) setDropSchedule([]);
      setResampledPath([]);
      return;
    }

    // 1) Smooth sample along Catmull-Rom, then resample uniformly
    const smooth = sampleCatmullRom(points, 24);
    const uniform = resampleUniform(smooth, Math.max(1, sampleStepPx));
    setResampledPath(uniform);

    // 2) Sample image along path -> intensity in [0,1], where 1 means "ink"
    // Convert image grayscale: intensity = 1 - gray
    const f = uniform.map((p) => 1 - grayscaleAt(imgData, p.x, p.y));

    // 3) Synthesize droplets according to mode
    let drops = [];
    let g = new Array(f.length).fill(0);

    const stepPx = Math.max(minSpacingPx, sampleStepPx);
    const stepIdx = Math.max(1, Math.round(stepPx / sampleStepPx));

    if (mode === "PWM") {
      const widthRangePx = Math.max(0, widthMaxPx - widthMinPx);
      for (let i = 0; i < f.length; i += stepIdx) {
        const v = clamp(f[i], 0, 1);
        const wpx = widthMinPx + v * widthRangePx;
        const wmm = wpx * mmPerPixel;
        const s_px = i * sampleStepPx;
        const s_mm = s_px * mmPerPixel;
        const t_ms = (s_mm / feedSpeed) * 1000;
        drops.push({ s_px, s_mm, t_ms, width_mm: wmm, amplitude: 1.0 });
        g[i] = widthRangePx > 0 ? (wpx - widthMinPx) / widthRangePx : 0;
      }
    } else if (mode === "AM") {
      const w0mm = 0.5 * (widthMinMm + widthMaxMm);
      for (let i = 0; i < f.length; i += stepIdx) {
        const v = clamp(f[i], 0, 1);
        const s_px = i * sampleStepPx;
        const s_mm = s_px * mmPerPixel;
        const t_ms = (s_mm / feedSpeed) * 1000;
        drops.push({ s_px, s_mm, t_ms, width_mm: w0mm, amplitude: v });
        g[i] = v;
      }
    } else if (mode === "DITHER") {
      // 1D Floyd–Steinberg style error diffusion to next 4 samples
      const fCopy = f.slice();
      const weights = [7 / 16, 5 / 16, 3 / 16, 1 / 16];
      const w0mm = 0.5 * (widthMinMm + widthMaxMm);
      for (let i = 0; i < fCopy.length; i++) {
        const v = clamp(fCopy[i], 0, 1);
        const out = v >= threshold ? 1 : 0;
        const err = v - out;
        g[i] = out;
        for (let k = 1; k <= 4; k++) {
          if (i + k < fCopy.length) fCopy[i + k] += err * weights[k - 1];
        }
        // Place droplets sparsely by stepIdx
        if (i % stepIdx === 0 && out > 0) {
          const s_px = i * sampleStepPx;
          const s_mm = s_px * mmPerPixel;
          const t_ms = (s_mm / feedSpeed) * 1000;
          drops.push({ s_px, s_mm, t_ms, width_mm: w0mm, amplitude: 1.0 });
        }
      }
    }

    setFSignal(f);
    setGSignal(g);
    // 手動スケジュール使用時は canvas 由来のドロップを上書きしない
    if (!useManualSchedule) setDropSchedule(drops);

    console.log('recompute completed:', {
      fSignalLength: f.length,
      gSignalLength: g.length,
      dropScheduleLength: drops.length,
      resampledPathLength: uniform.length
    });
  };

  // ----------------- Drawing: main preview -----------------
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    // Clear with background color
    ctx.fillStyle = "#1a1a1a"; // dark background
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Draw target image as grayscale background
    if (offscreenRef.current) {
      ctx.save();
      ctx.globalAlpha = 0.4; // More transparent background
      ctx.drawImage(offscreenRef.current, 0, 0, canvasW, canvasH);
      ctx.restore();
    }

    // Draw tube as hollow structure with blue fill only where it overlaps with content
    // Use the same points array that includes both manual and pattern points
    if (points.length >= 2) {
      // Use the same resolution as manual points
      const smooth = sampleCatmullRom(points, 24);
      const tubeWidth = mmToPx(physicalUnits.tubeDiameterMm, mmPerPixel); // Tube width in pixels

      if (smooth.length > 1) {
        // Calculate perpendicular vectors for tube edges
        const tubeEdges = [];
        for (let i = 0; i < smooth.length; i++) {
          let dx, dy;
          if (i === 0) {
            // First point: use direction to next point
            dx = smooth[i + 1].x - smooth[i].x;
            dy = smooth[i + 1].y - smooth[i].y;
          } else if (i === smooth.length - 1) {
            // Last point: use direction from previous point
            dx = smooth[i].x - smooth[i - 1].x;
            dy = smooth[i].y - smooth[i - 1].y;
          } else {
            // Middle points: use average direction
            dx = smooth[i + 1].x - smooth[i - 1].x;
            dy = smooth[i + 1].y - smooth[i - 1].y;
          }

          // Normalize and get perpendicular vector
          const length = Math.sqrt(dx * dx + dy * dy);
          if (length > 0) {
            const perpX = (-dy / length) * tubeWidth / 2;
            const perpY = (dx / length) * tubeWidth / 2;

            tubeEdges.push({
              top: { x: smooth[i].x + perpX, y: smooth[i].y + perpY },
              bottom: { x: smooth[i].x - perpX, y: smooth[i].y - perpY },
              center: { x: smooth[i].x, y: smooth[i].y }
            });
          }
        }

        // Draw tube outline (hollow)
        ctx.strokeStyle = "#ffffff"; // white tube outline
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(tubeEdges[0].top.x, tubeEdges[0].top.y);
        for (let i = 1; i < tubeEdges.length; i++) {
          ctx.lineTo(tubeEdges[i].top.x, tubeEdges[i].top.y);
        }
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(tubeEdges[0].bottom.x, tubeEdges[0].bottom.y);
        for (let i = 1; i < tubeEdges.length; i++) {
          ctx.lineTo(tubeEdges[i].bottom.x, tubeEdges[i].bottom.y);
        }
        ctx.stroke();

        // Draw droplets where tube overlaps with content
        if (offscreenRef.current && imgData) {
          const imageData = imgData;
          const data = imageData.data;

          // Sample points along the tube centerline with higher density
          const samplePoints = [];
          for (let i = 0; i < tubeEdges.length; i++) {
            const center = tubeEdges[i].center;
            samplePoints.push(center);

            // Add intermediate points for higher droplet density
            if (i < tubeEdges.length - 1) {
              const nextCenter = tubeEdges[i + 1].center;
              const midX = (center.x + nextCenter.x) / 2;
              const midY = (center.y + nextCenter.y) / 2;
              samplePoints.push({ x: midX, y: midY });
            }
          }

          // Draw droplets at points where tube overlaps with content
          for (let i = 0; i < samplePoints.length; i++) {
            const point = samplePoints[i];
            const x = Math.floor(point.x);
            const y = Math.floor(point.y);

            // Check if point is within canvas bounds
            if (x >= 0 && x < canvasW && y >= 0 && y < canvasH) {
              const pixelIndex = (y * canvasW + x) * 4;
              const r = data[pixelIndex];
              const g = data[pixelIndex + 1];
              const b = data[pixelIndex + 2];
              const a = data[pixelIndex + 3];

              // Calculate intensity (grayscale value)
              const intensity = (r + g + b) / 3;

              // Only draw droplet if there's content (not white background)
              if (intensity < 240) { // Threshold to detect content vs background
                // Calculate droplet density based on intensity (darker = more droplets)
                const density = (255 - intensity) / 255; // 0 (white) to 1 (black)

                // Make sparse regions deterministic and regular:
                // Map density (0..1) to one of 10 levels, then to a stride (draw every Nth point)
                const level = Math.max(1, Math.min(10, Math.round(density * 9) + 1));
                const strideTable = [12, 10, 9, 8, 7, 6, 5, 4, 3, 2];
                const stride = strideTable[level - 1];
                const shouldDraw = (i % stride) === 0;

                if (shouldDraw) {
                  const dropletSize = 4; // Fixed size for consistent appearance
                  const alpha = 0.8; // Fixed alpha for consistent appearance

                  ctx.save();

                  // Draw droplet with vibrant blue color
                  ctx.fillStyle = `rgba(0, 191, 255, ${alpha})`; // bright cyan blue
                  ctx.beginPath();
                  ctx.arc(point.x, point.y, dropletSize, 0, Math.PI * 2);
                  ctx.fill();

                  // Add inner highlight
                  ctx.fillStyle = `rgba(135, 206, 250, ${alpha * 0.7})`; // light blue highlight
                  ctx.beginPath();
                  ctx.arc(point.x, point.y, dropletSize * 0.6, 0, Math.PI * 2);
                  ctx.fill();

                  // Add subtle glow effect
                  ctx.shadowColor = `rgba(0, 191, 255, ${alpha * 0.4})`;
                  ctx.shadowBlur = dropletSize * 1.2;
                  ctx.fillStyle = `rgba(0, 191, 255, ${alpha * 0.3})`;
                  ctx.beginPath();
                  ctx.arc(point.x, point.y, dropletSize * 1.1, 0, Math.PI * 2);
                  ctx.fill();

                  ctx.restore();
                }
              }
            }
          }
        }
      }
    }

    // Droplets are now represented by the blue fill in the tube where it overlaps with content

    // Draw content objects (only in content mode)
    if (viewMode === 'content') {
      contentObjects.forEach(obj => {
        drawContentObject(ctx, obj, obj.id === selectedObjectId, editingTextId);
      });

      // Draw line/arrow preview while drawing
      if (lineDrawing && (toolMode === 'line' || toolMode === 'arrow')) {
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(lineDrawing.startX, lineDrawing.startY);
        ctx.lineTo(lineDrawing.endX, lineDrawing.endY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw arrow preview if arrow tool
        if (toolMode === 'arrow') {
          const angle = Math.atan2(lineDrawing.endY - lineDrawing.startY, lineDrawing.endX - lineDrawing.startX);
          const arrowLength = 10;
          const arrowAngle = Math.PI / 6; // 30 degrees

          ctx.fillStyle = '#3b82f6';
          ctx.beginPath();
          ctx.moveTo(lineDrawing.endX, lineDrawing.endY);
          ctx.lineTo(
            lineDrawing.endX - arrowLength * Math.cos(angle - arrowAngle),
            lineDrawing.endY - arrowLength * Math.sin(angle - arrowAngle)
          );
          ctx.lineTo(
            lineDrawing.endX - arrowLength * Math.cos(angle + arrowAngle),
            lineDrawing.endY - arrowLength * Math.sin(angle + arrowAngle)
          );
          ctx.closePath();
          ctx.fill();
        }
      }

      // Draw resize handles for selected object
      if (selectedObjectId) {
        const selectedObj = contentObjects.find(obj => obj.id === selectedObjectId);
        if (selectedObj) {
          drawResizeHandles(ctx, selectedObj);
        }
      }
    }

    // Draw pattern points and generated paths (in path mode only for pattern setup)
    if (viewMode === 'path' && patternMode) {
      // Draw pattern start/end points
      if (patternStartPoint) {
        ctx.fillStyle = "#10b981"; // emerald-500
        drawCircle(ctx, patternStartPoint.x, patternStartPoint.y, 8, 1);
        ctx.fillStyle = "#ffffff";
        ctx.font = "12px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("START", patternStartPoint.x, patternStartPoint.y - 15);
      }

      if (patternEndPoint) {
        ctx.fillStyle = "#ef4444"; // red-500
        drawCircle(ctx, patternEndPoint.x, patternEndPoint.y, 8, 1);
        ctx.fillStyle = "#ffffff";
        ctx.font = "12px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("END", patternEndPoint.x, patternEndPoint.y - 15);
      }

      // Draw connection line between start and end points
      if (patternStartPoint && patternEndPoint) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(patternStartPoint.x, patternStartPoint.y);
        ctx.lineTo(patternEndPoint.x, patternEndPoint.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Draw control points (in both content and path modes)
    if ((viewMode === 'content' || viewMode === 'path') && points.length >= 2) {
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        // Use different opacity for content mode (more subtle)
        const isContentMode = viewMode === 'content';
        const pointColor = i === hoverIdx ? "#ef4444" : "#0ea5e9"; // red-500 : sky-500
        ctx.fillStyle = pointColor;
        ctx.globalAlpha = isContentMode ? 0.6 : 1.0;
        drawCircle(ctx, p.x, p.y, isContentMode ? 4 : 6, 1);
        ctx.globalAlpha = 1.0;

        // Draw point index (only in path mode for clarity)
        if (viewMode === 'path' && points.length > 1) {
          ctx.fillStyle = "#ffffff";
          ctx.font = "12px monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(i.toString(), p.x, p.y - 12);
        }
      }
    }

    // Draw grid overlay for Path Editor and Content Editor
    if ((viewMode === 'path' || viewMode === 'content') && showPathGrid && points.length >= 2) {
      ctx.save();
      ctx.strokeStyle = "rgba(100, 200, 255, 0.3)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);

      // Draw segment divisions along the path
      let accumulatedLength = 0;
      const smooth = sampleCatmullRom(points, 24);

      for (let i = 0; i < pathSegmentLengths.length; i++) {
        accumulatedLength += pathSegmentLengths[i];
        const totalPathLength = pathSegmentLengths.reduce((sum, len) => sum + len, 0);
        const ratio = accumulatedLength / totalPathLength;

        // Find position on path at this ratio
        let targetLength = 0;
        let currentLength = 0;
        for (let j = 1; j < smooth.length; j++) {
          const dx = smooth[j].x - smooth[j - 1].x;
          const dy = smooth[j].y - smooth[j - 1].y;
          const segLen = Math.sqrt(dx * dx + dy * dy);
          currentLength += segLen;
        }

        targetLength = currentLength * ratio;
        currentLength = 0;

        for (let j = 1; j < smooth.length; j++) {
          const dx = smooth[j].x - smooth[j - 1].x;
          const dy = smooth[j].y - smooth[j - 1].y;
          const segLen = Math.sqrt(dx * dx + dy * dy);

          if (currentLength + segLen >= targetLength) {
            const t = (targetLength - currentLength) / segLen;
            const x = lerp(smooth[j - 1].x, smooth[j].x, t);
            const y = lerp(smooth[j - 1].y, smooth[j].y, t);

            // Draw perpendicular line at segment boundary
            const perpX = -dy / segLen * 20;
            const perpY = dx / segLen * 20;

            ctx.beginPath();
            ctx.moveTo(x - perpX, y - perpY);
            ctx.lineTo(x + perpX, y + perpY);
            ctx.stroke();

            // Draw segment length label
            ctx.fillStyle = "rgba(100, 200, 255, 0.8)";
            ctx.font = "11px monospace";
            ctx.textAlign = "center";
            ctx.fillText(`${pathSegmentLengths[i].toFixed(1)}cm`, x, y - 25);
            break;
          }
          currentLength += segLen;
        }
      }

      ctx.restore();
    }
  }, [points, resampledPath, dropSchedule, sampleStepPx, mmPerPixel, hoverIdx, canvasW, canvasH, viewMode, contentObjects, selectedObjectId, patternMode, selectedPatternType, patternStartPoint, patternEndPoint, patternParams, showPathGrid, pathSegmentLengths]);

  // ----------------- Drawing: tube visualization -----------------
  useEffect(() => {
    const canvas = tubeVisualizationRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect) return;

    // Add error handling and validation
    try {
      // Debug logging
      console.log('Tube Visualization render:', {
        pointsLength: points.length,
        resampledPathLength: resampledPath?.length,
        imgDataExists: !!imgData,
        fSignalLength: fSignal?.length,
        gSignalLength: gSignal?.length,
        dropScheduleLength: dropSchedule?.length,
        tubeVisualizationScale: tubeVisualizationScale,
        rectWidth: rect.width,
        rectHeight: rect.height,
        totalLength: points.length >= 2 && resampledPath ? (() => {
          let total = 0;
          for (let i = 1; i < resampledPath.length; i++) {
            const dx = resampledPath[i].x - resampledPath[i - 1].x;
            const dy = resampledPath[i].y - resampledPath[i - 1].y;
            total += Math.sqrt(dx * dx + dy * dy);
          }
          return total;
        })() : 0
      });

      if (points.length >= 2 && resampledPath && resampledPath.length > 0 && imgData && fSignal && gSignal && fSignal.length > 0 && gSignal.length > 0) {
        // Calculate total path length
        let totalLength = 0;
        for (let i = 1; i < resampledPath.length; i++) {
          const dx = resampledPath[i].x - resampledPath[i - 1].x;
          const dy = resampledPath[i].y - resampledPath[i - 1].y;
          totalLength += Math.sqrt(dx * dx + dy * dy);
        }

        // Calculate canvas width based on total length (with some padding)
        const scale = tubeVisualizationScale || 1; // user-adjustable scale with fallback
        const baseWidth = 800; // Fixed base width, independent of parent container
        const canvasWidth = Math.max(baseWidth, totalLength * scale + 100); // minimum width + padding
        const canvasHeight = 120; // fixed height

        // Ensure minimum canvas size
        const minWidth = 400;
        const finalWidth = Math.max(minWidth, canvasWidth);

        canvas.width = finalWidth * dpr;
        canvas.height = canvasHeight * dpr;
        ctx.scale(dpr, dpr);

        // Clear canvas
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, finalWidth, canvasHeight);

        // Draw tube as a straight line
        const tubeHeight = 40;
        const tubeY = canvasHeight / 2;
        const margin = 50;
        const tubeWidth = finalWidth - margin * 2;

        // Draw tube outline
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.strokeRect(margin, tubeY - tubeHeight / 2, tubeWidth, tubeHeight);

        // Draw tube fill
        ctx.fillStyle = "#1a1a1a";
        ctx.fillRect(margin, tubeY - tubeHeight / 2, tubeWidth, tubeHeight);

        // Draw droplets along the tube synchronized with display result
        if (fSignal && gSignal && fSignal.length > 0 && gSignal.length > 0) {
          // Sample along the path to create droplets based on f/g signals
          const sampleStep = Math.max(1, Math.floor(totalLength / 200)); // Sample every few pixels
          for (let s = 0; s < totalLength; s += sampleStep) {
            const sampleIndex = Math.max(0, Math.min(fSignal.length - 1, Math.round(s / sampleStepPx)));
            const fVal = (fSignal[sampleIndex] !== undefined) ? fSignal[sampleIndex] : 0; // target density [0,1]
            const gVal = (gSignal[sampleIndex] !== undefined) ? gSignal[sampleIndex] : 0; // synthesized [0,1]

            // Decide visibility by mode
            let visible = false;
            let alpha = 0;
            let size = 0;
            if (mode === "PWM") {
              // PWM: presence when width > min => gVal > 0
              visible = gVal > 0.001;
              alpha = Math.max(0.15, Math.min(1, gVal));
              size = 3 + 3 * gVal;
            } else if (mode === "AM") {
              // AM: amplitude encodes density
              visible = fVal > 0.001;
              alpha = Math.max(0.15, Math.min(1, gVal));
              size = 2 + 4 * gVal;
            } else if (mode === "DITHER") {
              // Dither: only show if quantized on (gVal ~ 1 at some samples)
              visible = gVal >= threshold;
              alpha = visible ? 0.8 : 0;
              size = visible ? 3.5 : 0;
            }

            if (!visible) continue;

            // Clamp sizes
            size = Math.max(1.5, Math.min(6, size));

            const x = margin + s * scale; // straight mapping by arc-length

            // Draw droplet (no glow to avoid filling look)
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.fillStyle = "#00bfff";
            ctx.beginPath();
            ctx.arc(x, tubeY, size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Draw start and end markers
        ctx.fillStyle = "#10b981"; // green for start
        ctx.beginPath();
        ctx.arc(margin, tubeY, 8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = "#ef4444"; // red for end
        const endX = margin + totalLength * scale;
        ctx.beginPath();
        ctx.arc(endX, tubeY, 8, 0, Math.PI * 2);
        ctx.fill();

        // Draw labels
        ctx.fillStyle = "#ffffff";
        ctx.font = "12px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("START", margin, tubeY - 20);
        ctx.fillText("END", endX, tubeY - 20);

        // Draw length indicator
        ctx.fillStyle = "#666666";
        ctx.font = "10px monospace";
        ctx.textAlign = "left";
        ctx.fillText(`Length: ${totalLength.toFixed(1)}px`, margin, 20);
        ctx.fillText(`Samples: ${fSignal ? fSignal.length : 0}`, margin, 35);
        ctx.fillText(`Canvas: ${finalWidth.toFixed(0)}px wide`, margin, 50);

        // Debug info
        if (fSignal && fSignal.length > 0) {
          const firstF = fSignal[0];
          const lastF = fSignal[fSignal.length - 1];
          const firstG = gSignal ? gSignal[0] : 0;
          const lastG = gSignal ? gSignal[gSignal.length - 1] : 0;
          ctx.fillText(`First: f=${firstF.toFixed(2)}, g=${firstG.toFixed(2)}`, margin, 65);
          ctx.fillText(`Last: f=${lastF.toFixed(2)}, g=${lastG.toFixed(2)}`, margin, 80);
        }
      } else {
        // Show message when no content or path
        const canvasWidth = 800; // Fixed width, independent of parent container
        const canvasHeight = 120;

        canvas.width = canvasWidth * dpr;
        canvas.height = canvasHeight * dpr;
        ctx.scale(dpr, dpr);

        // Clear canvas
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);

        // Draw message
        ctx.fillStyle = "#666666";
        ctx.font = "14px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        // Debug: Log why visualization is not showing
        const reasons = [];
        if (points.length < 2) reasons.push("No path");
        if (!resampledPath || resampledPath.length === 0) reasons.push("No resampled path");
        if (!imgData) reasons.push("No content");
        if (!fSignal || fSignal.length === 0) reasons.push("No fSignal");
        if (!gSignal || gSignal.length === 0) reasons.push("No gSignal");

        console.log('Tube Visualization not showing:', reasons);

        if (!imgData) {
          ctx.fillText("Add content (text/image) to see droplet visualization", canvasWidth / 2, canvasHeight / 2);
        } else if (points.length < 2) {
          ctx.fillText("Add a path to see droplet visualization", canvasWidth / 2, canvasHeight / 2);
        } else if (!fSignal || fSignal.length === 0 || !gSignal || gSignal.length === 0) {
          ctx.fillText("Processing signals...", canvasWidth / 2, canvasHeight / 2);
        } else {
          ctx.fillText("Visualization error - check console", canvasWidth / 2, canvasHeight / 2);
        }
      }
    } catch (error) {
      console.error('Tube Visualization error:', error);
      // Clear canvas and show error message
      const canvasWidth = 800; // Fixed width, independent of parent container
      const canvasHeight = 120;

      canvas.width = canvasWidth * dpr;
      canvas.height = canvasHeight * dpr;
      ctx.scale(dpr, dpr);

      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);

      ctx.fillStyle = "#ff4444";
      ctx.font = "14px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Visualization Error - Please refresh", canvasWidth / 2, canvasHeight / 2);
    }
  }, [points, resampledPath, dropSchedule, tubeVisualizationScale, imgData, fSignal, gSignal, mode, threshold, sampleStepPx]);


  // ----------------- Pointer interactions -----------------
  const hitRadius = 12;

  // Get mouse coordinates relative to canvas (accounting for device pixel ratio)
  const getCanvasCoords = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = canvasW / rect.width;
    const scaleY = canvasH / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  };

  // Helper function to get resize handle at position
  const getResizeHandleAt = (x, y, obj) => {
    const handleSize = 8;
    const handles = [
      { id: 'nw', x: obj.x - handleSize / 2, y: obj.y - handleSize / 2 },
      { id: 'ne', x: obj.x + obj.width - handleSize / 2, y: obj.y - handleSize / 2 },
      { id: 'sw', x: obj.x - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
      { id: 'se', x: obj.x + obj.width - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
      { id: 'n', x: obj.x + obj.width / 2 - handleSize / 2, y: obj.y - handleSize / 2 },
      { id: 's', x: obj.x + obj.width / 2 - handleSize / 2, y: obj.y + obj.height - handleSize / 2 },
      { id: 'e', x: obj.x + obj.width - handleSize / 2, y: obj.y + obj.height / 2 - handleSize / 2 },
      { id: 'w', x: obj.x - handleSize / 2, y: obj.y + obj.height / 2 - handleSize / 2 }
    ];

    for (const handle of handles) {
      if (x >= handle.x && x <= handle.x + handleSize && y >= handle.y && y <= handle.y + handleSize) {
        return handle.id;
      }
    }
    return null;
  };

  const onPointerDown = (e) => {
    e.preventDefault();
    const { x, y } = getCanvasCoords(e);

    if (viewMode === 'content') {
      // Content mode: handle object selection and creation
      if (toolMode === 'select') {
        // SELECT MODE: Only select objects, don't create new ones
        // Check if clicking on resize handle first
        if (selectedObjectId) {
          const selectedObj = contentObjects.find(obj => obj.id === selectedObjectId);
          if (selectedObj) {
            const handle = getResizeHandleAt(x, y, selectedObj);
            if (handle) {
              setResizeHandle(handle);
              setResizeStart({ x: selectedObj.x, y: selectedObj.y, width: selectedObj.width, height: selectedObj.height });
              return;
            }
          }
        }

        // Find clicked object with expanded hit area for edges
        let clickedObject = null;
        const hitMargin = 8; // Extra pixels around objects for easier selection

        for (let i = contentObjects.length - 1; i >= 0; i--) {
          const obj = contentObjects[i];

          // Special handling for lines and arrows
          if (obj.type === 'line' || obj.type === 'arrow') {
            // For lines/arrows, check distance to line
            const startX = obj.startX !== undefined ? obj.startX : obj.x;
            const startY = obj.startY !== undefined ? obj.startY : obj.y;
            const endX = obj.endX !== undefined ? obj.endX : obj.x + obj.width;
            const endY = obj.endY !== undefined ? obj.endY : obj.y + obj.height;

            // Calculate distance from point to line
            const A = x - startX;
            const B = y - startY;
            const C = endX - startX;
            const D = endY - startY;

            const dot = A * C + B * D;
            const lenSq = C * C + D * D;
            let param = -1;
            if (lenSq !== 0) {
              param = dot / lenSq;
            }

            let xx, yy;
            if (param < 0) {
              xx = startX;
              yy = startY;
            } else if (param > 1) {
              xx = endX;
              yy = endY;
            } else {
              xx = startX + param * C;
              yy = startY + param * D;
            }

            const dx = x - xx;
            const dy = y - yy;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance <= hitMargin + 2) { // Extra margin for lines
              clickedObject = obj;
              break;
            }
          } else {
            // For other shapes, check if click is within expanded bounds
            if (x >= obj.x - hitMargin && x <= obj.x + obj.width + hitMargin &&
              y >= obj.y - hitMargin && y <= obj.y + obj.height + hitMargin) {
              clickedObject = obj;
              break;
            }
          }
        }

        if (clickedObject) {
          setSelectedObjectId(clickedObject.id);
          setIsDragging(true);
          setDragOffset({ x: x - clickedObject.x, y: y - clickedObject.y });
        } else {
          setSelectedObjectId(null);
        }
      } else {
        // INSERT MODE: Create new objects
        if (toolMode === 'line' || toolMode === 'arrow') {
          // Start line/arrow drawing with drag
          setLineDrawing({ startX: x, startY: y, endX: x, endY: y });
        } else {
          const newId = `${toolMode}-${Date.now()}`;
          const newObj = {
            id: newId,
            type: toolMode,
            x: x - 50,
            y: y - 25,
            width: 100,
            height: 50,
            text: toolMode === 'text' ? 'Text' : '',
            fontSize: 24,
            color: '#000000',
            fontWeight: 'normal',
            fontFamily: 'Inter',
            textAlign: toolMode === 'text' ? 'center' : 'left',
            fillColor: toolMode === 'text' ? 'transparent' : '#000000',
            fillOpacity: 1,
            grayscaleValue: 0, // 0 = black, 1 = white (default to black)
            lineDash: [],
            rotation: 0
          };

          setContentObjects(prev => [...prev, newObj]);
          setSelectedObjectId(newId); // Select the newly created object
          setToolMode('select'); // Switch back to select mode
        }
      }
    } else if (viewMode === 'path') {
      // Path mode: handle pattern point setting and manual point editing
      if (patternMode) {
        // Pattern point setting mode
        if (!patternStartPoint) {
          setPatternStartPoint({ x, y });
        } else if (!patternEndPoint) {
          setPatternEndPoint({ x, y });
          // Generate parallel points and REPLACE manual points (unify to manual)
          const patternPoints = generatePatternPoints('parallel', patternStartPoint, { x, y }, patternParams);
          setPoints(patternPoints);
        } else {
          // Reset and start over
          setPatternStartPoint({ x, y });
          setPatternEndPoint(null);
          setPoints([]);
        }
      } else {
        // Manual path point editing (works in both manual and pattern mode)
        // find existing point to drag
        let idx = -1;
        for (let i = 0; i < points.length; i++) {
          if (dist({ x, y }, points[i]) <= hitRadius) {
            idx = i;
            break;
          }
        }

        if (idx !== -1) {
          setDragIdx(idx);
        } else {
          // add new point at end
          setPoints((ps) => [...ps, { x, y }]);
        }
      }
    }
  };

  const onPointerMove = (e) => {
    const { x, y } = getCanvasCoords(e);

    if (viewMode === 'content') {
      // Handle line/arrow drawing
      if (lineDrawing && (toolMode === 'line' || toolMode === 'arrow')) {
        setLineDrawing(prev => ({ ...prev, endX: x, endY: y }));
        return;
      }

      // Content mode: handle object dragging and resizing
      if (resizeHandle && selectedObjectId) {
        // Handle resizing
        const selectedObj = contentObjects.find(obj => obj.id === selectedObjectId);
        if (selectedObj) {
          let newX = resizeStart.x;
          let newY = resizeStart.y;
          let newWidth = resizeStart.width;
          let newHeight = resizeStart.height;

          // Calculate deltas based on the resize handle
          let deltaX, deltaY;
          if (resizeHandle.includes('e')) {
            deltaX = x - (resizeStart.x + resizeStart.width);
          } else if (resizeHandle.includes('w')) {
            deltaX = x - resizeStart.x;
          } else {
            deltaX = 0;
          }

          if (resizeHandle.includes('s')) {
            deltaY = y - (resizeStart.y + resizeStart.height);
          } else if (resizeHandle.includes('n')) {
            deltaY = y - resizeStart.y;
          } else {
            deltaY = 0;
          }

          // Check if Shift key is pressed for maintaining aspect ratio
          const maintainAspectRatio = e.shiftKey;
          const aspectRatio = resizeStart.width / resizeStart.height;

          switch (resizeHandle) {
            case 'nw':
              newX = resizeStart.x + deltaX;
              newY = resizeStart.y + deltaY;
              newWidth = resizeStart.width - deltaX;
              newHeight = resizeStart.height - deltaY;
              if (maintainAspectRatio) {
                const maxDelta = Math.max(Math.abs(deltaX), Math.abs(deltaY));
                newWidth = resizeStart.width - maxDelta * Math.sign(deltaX);
                newHeight = newWidth / aspectRatio;
                newX = resizeStart.x + (resizeStart.width - newWidth);
                newY = resizeStart.y + (resizeStart.height - newHeight);
              }
              break;
            case 'ne':
              newY = resizeStart.y + deltaY;
              newWidth = resizeStart.width + deltaX;
              newHeight = resizeStart.height - deltaY;
              if (maintainAspectRatio) {
                const maxDelta = Math.max(Math.abs(deltaX), Math.abs(deltaY));
                newWidth = resizeStart.width + maxDelta * Math.sign(deltaX);
                newHeight = newWidth / aspectRatio;
                newY = resizeStart.y + (resizeStart.height - newHeight);
              }
              break;
            case 'sw':
              newX = resizeStart.x + deltaX;
              newWidth = resizeStart.width - deltaX;
              newHeight = resizeStart.height + deltaY;
              if (maintainAspectRatio) {
                const maxDelta = Math.max(Math.abs(deltaX), Math.abs(deltaY));
                newWidth = resizeStart.width - maxDelta * Math.sign(deltaX);
                newHeight = newWidth / aspectRatio;
                newX = resizeStart.x + (resizeStart.width - newWidth);
              }
              break;
            case 'se':
              newWidth = resizeStart.width + deltaX;
              newHeight = resizeStart.height + deltaY;
              if (maintainAspectRatio) {
                const maxDelta = Math.max(Math.abs(deltaX), Math.abs(deltaY));
                newWidth = resizeStart.width + maxDelta * Math.sign(deltaX);
                newHeight = newWidth / aspectRatio;
              }
              break;
            case 'n':
              newY = resizeStart.y + deltaY;
              newHeight = resizeStart.height - deltaY;
              if (maintainAspectRatio) {
                newHeight = resizeStart.height - deltaY;
                newWidth = newHeight * aspectRatio;
                newX = resizeStart.x + (resizeStart.width - newWidth) / 2;
              }
              break;
            case 's':
              newHeight = resizeStart.height + deltaY;
              if (maintainAspectRatio) {
                newHeight = resizeStart.height + deltaY;
                newWidth = newHeight * aspectRatio;
                newX = resizeStart.x + (resizeStart.width - newWidth) / 2;
              }
              break;
            case 'e':
              newWidth = resizeStart.width + deltaX;
              if (maintainAspectRatio) {
                newWidth = resizeStart.width + deltaX;
                newHeight = newWidth / aspectRatio;
                newY = resizeStart.y + (resizeStart.height - newHeight) / 2;
              }
              break;
            case 'w':
              newX = resizeStart.x + deltaX;
              newWidth = resizeStart.width - deltaX;
              if (maintainAspectRatio) {
                newWidth = resizeStart.width - deltaX;
                newHeight = newWidth / aspectRatio;
                newX = resizeStart.x + (resizeStart.width - newWidth);
                newY = resizeStart.y + (resizeStart.height - newHeight) / 2;
              }
              break;
          }

          // Ensure minimum size
          newWidth = Math.max(10, newWidth);
          newHeight = Math.max(10, newHeight);

          setContentObjects(prev => prev.map(obj =>
            obj.id === selectedObjectId
              ? { ...obj, x: newX, y: newY, width: newWidth, height: newHeight }
              : obj
          ));
        }
      } else if (isDragging && selectedObjectId) {
        // Handle dragging
        const selectedObj = contentObjects.find(obj => obj.id === selectedObjectId);
        if (selectedObj) {
          setContentObjects(prev => prev.map(obj =>
            obj.id === selectedObjectId
              ? { ...obj, x: x - dragOffset.x, y: y - dragOffset.y }
              : obj
          ));
        }
      }
    } else if (viewMode === 'path') {
      // Path mode: handle pattern area and path point editing
      if (patternMode) {
        // Handle pattern area dragging
        if (isDragging && selectedObjectId) {
          const selectedArea = patternAreas.find(area => area.id === selectedObjectId);
          if (selectedArea) {
            setPatternAreas(prev => prev.map(area =>
              area.id === selectedObjectId
                ? { ...area, x: x - dragOffset.x, y: y - dragOffset.y }
                : area
            ));
          }
        }
      } else {
        // Legacy path point editing
        // Update hover state
        let hidx = -1;
        for (let i = 0; i < points.length; i++) {
          if (dist({ x, y }, points[i]) <= hitRadius) {
            hidx = i;
            break;
          }
        }
        setHoverIdx(hidx);

        // Update drag position
        if (dragIdx !== -1) {
          setPoints((ps) => ps.map((p, i) => (i === dragIdx ? { x, y } : p)));
        }
      }
    }
  };

  const onPointerUp = (e) => {
    e.preventDefault();

    // Complete line/arrow drawing
    if (lineDrawing && (toolMode === 'line' || toolMode === 'arrow')) {
      const newId = `${toolMode}-${Date.now()}`;
      const newObj = {
        id: newId,
        type: toolMode,
        x: Math.min(lineDrawing.startX, lineDrawing.endX),
        y: Math.min(lineDrawing.startY, lineDrawing.endY),
        width: Math.abs(lineDrawing.endX - lineDrawing.startX),
        height: Math.abs(lineDrawing.endY - lineDrawing.startY),
        startX: lineDrawing.startX,
        startY: lineDrawing.startY,
        endX: lineDrawing.endX,
        endY: lineDrawing.endY,
        strokeWidth: 2, // Line width in pixels
        lineDash: []
      };

      setContentObjects(prev => [...prev, newObj]);
      setSelectedObjectId(newId); // Select the newly created line/arrow
      setLineDrawing(null);
      setToolMode('select'); // Switch back to select mode
    }

    setDragIdx(-1);
    setIsDragging(false);
    setResizeHandle(null);
  };

  const onPointerLeave = (e) => {
    setDragIdx(-1);
    setHoverIdx(-1);
    setIsDragging(false);
    setResizeHandle(null);
  };

  const onDoubleClick = (e) => {
    e.preventDefault();
    const { x, y } = getCanvasCoords(e);

    if (viewMode === 'content' && toolMode === 'select') {
      // Find double-clicked object with expanded hit area
      let clickedObject = null;
      const hitMargin = 8; // Extra pixels around objects for easier selection

      for (let i = contentObjects.length - 1; i >= 0; i--) {
        const obj = contentObjects[i];

        // Special handling for lines and arrows
        if (obj.type === 'line' || obj.type === 'arrow') {
          // For lines/arrows, check distance to line
          const startX = obj.startX !== undefined ? obj.startX : obj.x;
          const startY = obj.startY !== undefined ? obj.startY : obj.y;
          const endX = obj.endX !== undefined ? obj.endX : obj.x + obj.width;
          const endY = obj.endY !== undefined ? obj.endY : obj.y + obj.height;

          // Calculate distance from point to line
          const A = x - startX;
          const B = y - startY;
          const C = endX - startX;
          const D = endY - startY;

          const dot = A * C + B * D;
          const lenSq = C * C + D * D;
          let param = -1;
          if (lenSq !== 0) {
            param = dot / lenSq;
          }

          let xx, yy;
          if (param < 0) {
            xx = startX;
            yy = startY;
          } else if (param > 1) {
            xx = endX;
            yy = endY;
          } else {
            xx = startX + param * C;
            yy = startY + param * D;
          }

          const dx = x - xx;
          const dy = y - yy;
          const distance = Math.sqrt(dx * dx + dy * dy);

          if (distance <= hitMargin + 2) { // Extra margin for lines
            clickedObject = obj;
            break;
          }
        } else {
          // For other shapes, check if click is within expanded bounds
          if (x >= obj.x - hitMargin && x <= obj.x + obj.width + hitMargin &&
            y >= obj.y - hitMargin && y <= obj.y + obj.height + hitMargin) {
            clickedObject = obj;
            break;
          }
        }
      }

      // If it's a text object, start inline editing
      if (clickedObject && clickedObject.type === 'text') {
        setEditingTextId(clickedObject.id);
        setSelectedObjectId(clickedObject.id);
      }
    }
  };

  const onContextMenu = (e) => {
    e.preventDefault();
    const { x, y } = getCanvasCoords(e);

    if (viewMode === 'content') {
      // Content mode: delete selected object
      if (selectedObjectId) {
        setContentObjects(prev => prev.filter(obj => obj.id !== selectedObjectId));
        setSelectedObjectId(null);
      }
    } else if (viewMode === 'path') {
      // Path mode: delete pattern area or path point
      if (patternMode && selectedObjectId) {
        setPatternAreas(prev => prev.filter(area => area.id !== selectedObjectId));
        setSelectedObjectId(null);
      } else {
        // Legacy path point deletion
        let best = { i: -1, d: 1e9 };
        for (let i = 0; i < points.length; i++) {
          const di = dist({ x, y }, points[i]);
          if (di < best.d) best = { i, d: di };
        }

        if (best.d <= hitRadius && points.length > 2) {
          setPoints((ps) => ps.filter((_, i) => i !== best.i));
        }
      }
    }
  };

  // ----------------- Export -----------------
  const exportJSON = () => {
    const payload = {
      curve_length_mm: (resampledPath.length * sampleStepPx) * mmPerPixel,
      feed_speed_mm_per_s: feedSpeed,
      drops: dropSchedule.map((d) => ({
        s_mm: Number(d.s_mm.toFixed(3)),
        t_ms: Number(d.t_ms.toFixed(2)),
        width_mm: Number(d.width_mm.toFixed(3)),
        amplitude: Number(d.amplitude.toFixed(3)),
      })),
      constraints: {
        min_spacing_mm: minSpacingMm,
        width_range_mm: [widthMinMm, widthMaxMm],
        diffusion_sigma_mm: sigmaMm,
      },
      mode,
      mm_per_pixel: mmPerPixel,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "drop_schedule.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportCSV = () => {
    const header = ["s_mm", "t_ms", "width_mm", "amplitude"];
    const rows = dropSchedule.map((d) => [
      d.s_mm.toFixed(3),
      d.t_ms.toFixed(2),
      d.width_mm.toFixed(3),
      d.amplitude.toFixed(3),
    ]);
    const csv = toCSV(rows, header);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "drop_schedule.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  // -------------- Import JSON (Manual Pattern) --------------
  const validateStep = (s) => {
    if (!s) return false;
    const ch0Ok = Number.isFinite(s.ch0) && s.ch0 >= 0 && s.ch0 <= 100;
    const ch1Ok = Number.isFinite(s.ch1) && s.ch1 >= 0 && s.ch1 <= 100;
    const durOk = Number.isFinite(s.duration) && s.duration >= 1;
    return ch0Ok && ch1Ok && durOk;
  };

  const buildStepsFromSegments = (json) => {
    try {
      const segs = Array.isArray(json?.segments) ? json.segments : [];
      const tubeLength = Number.isFinite(json?.tubeLengthCm) ? json.tubeLengthCm : 30;
      const calib = json?.calibration || calibrationParams;
      const feed = Number.isFinite(calib?.feedSpeed) ? calib.feedSpeed : calibrationParams.feedSpeed;
      const steps = segmentsToEHDSteps(segs, feed, 100, {
        denseCh0: calib?.denseCh0 ?? calibrationParams.denseCh0,
        denseDuration: calib?.denseDuration ?? calibrationParams.denseDuration,
        denseResistance: calib?.denseResistance ?? calibrationParams.denseResistance,
        sparseCh0: calib?.sparseCh0 ?? calibrationParams.sparseCh0,
        sparseDuration: calib?.sparseDuration ?? calibrationParams.sparseDuration,
        sparseResistance: calib?.sparseResistance ?? calibrationParams.sparseResistance,
        ch1: calib?.ch1 ?? calibrationParams.ch1,
        feedSpeed: feed,
      }, tubeLength);
      return steps;
    } catch (_) {
      return [];
    }
  };

  const extractStepsFromJson = (json) => {
    const direct = Array.isArray(json?.steps) ? json.steps : null;
    const generated = Array.isArray(json?.generated?.steps) ? json.generated.steps : null;
    const ehdSteps = Array.isArray(json?.ehdSteps) ? json.ehdSteps : null;
    let steps = direct || generated || ehdSteps || [];
    if (!steps.length) {
      steps = buildStepsFromSegments(json);
    }
    // Normalize and validate
    const normalized = steps.map((s) => ({
      ch0: Math.round(clamp(s.ch0 ?? 0, 0, 100)),
      ch1: Math.round(clamp(s.ch1 ?? calibrationParams.ch1, 0, 100)),
      duration: Math.round(Math.max(1, s.duration ?? 0)),
    })).filter(validateStep);
    return normalized;
  };

  const handleImportJsonFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const json = JSON.parse(text);
        const steps = extractStepsFromJson(json);
        if (!steps || steps.length === 0) {
          triggerToast("No valid steps found", "error");
          appendLog("Import failed: no valid steps");
          setImportedSteps(null);
          setImportedMeta(null);
          return;
        }
        setImportedSteps(steps);
        setImportedMeta({
          name: file.name,
          totalSteps: steps.length,
          note: json?.meta?.note || undefined,
        });
        appendLog(`Imported ${steps.length} steps from ${file.name}`);
        triggerToast("Imported JSON", "success");
      } catch (e) {
        triggerToast("Failed to read JSON", "error");
        appendLog(`Import error: ${e?.message || e}`);
      }
    };
    reader.onerror = () => {
      triggerToast("File read error", "error");
    };
    reader.readAsText(file);
  };

  // ----------------- Handlers -----------------
  const onImageLoad = (file) => {
    const img = new Image();
    img.onload = () => setImgObj(img);
    img.src = URL.createObjectURL(file);
  };

  // Handle image upload for content objects
  const handleImageUpload = (file) => {
    if (!file || !file.type.startsWith('image/')) {
      triggerToast("Please select a valid image file", "error");
      return;
    }

    const img = new Image();
    img.onload = () => {
      // Create image content object
      const newImageObj = {
        id: `img_${Date.now()}`,
        type: 'image',
        x: canvasW / 2 - img.width / 2, // Center on canvas
        y: canvasH / 2 - img.height / 2,
        width: img.width,
        height: img.height,
        image: img,
        rotation: 0,
        opacity: 1.0,
        brightness: 1.0,
        contrast: 1.0
      };

      setContentObjects(prev => [...prev, newImageObj]);
      setSelectedObjectId(newImageObj.id);
      triggerToast("Image added to canvas", "success");
    };
    img.onerror = () => {
      triggerToast("Failed to load image", "error");
    };
    img.src = URL.createObjectURL(file);
  };

  // Keyboard event handler for delete functionality and text editing
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (editingTextId) {
        // Handle text editing
        const editingObj = contentObjects.find(obj => obj.id === editingTextId);
        if (editingObj) {
          if (e.key === 'Enter' || e.key === 'Escape') {
            // Finish editing
            setEditingTextId(null);
          } else if (e.key === 'Backspace') {
            // Delete character
            setContentObjects(prev => prev.map(obj =>
              obj.id === editingTextId
                ? { ...obj, text: obj.text.slice(0, -1) }
                : obj
            ));
          } else if (e.key.length === 1) {
            // Add character
            setContentObjects(prev => prev.map(obj =>
              obj.id === editingTextId
                ? { ...obj, text: obj.text + e.key }
                : obj
            ));
          }
        }
        e.preventDefault();
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (viewMode === 'content' && selectedObjectId) {
          // Delete selected content object
          setContentObjects(prev => prev.filter(obj => obj.id !== selectedObjectId));
          setSelectedObjectId(null);
        } else if (viewMode === 'path' && hoverIdx >= 0 && points.length > 2) {
          // Delete selected path point (works in both manual and pattern mode)
          setPoints(prev => prev.filter((_, i) => i !== hoverIdx));
          setHoverIdx(-1);
        } else if (viewMode === 'path' && patternMode && !hoverIdx) {
          // Reset pattern points when no point is selected
          setPatternStartPoint(null);
          setPatternEndPoint(null);
          setPoints([]);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewMode, selectedObjectId, hoverIdx, points.length, patternMode, editingTextId, contentObjects]);

  // Regenerate pattern points when parameters change (parallel only)
  useEffect(() => {
    if (patternMode && patternStartPoint && patternEndPoint) {
      const patternPoints = generatePatternPoints('parallel', patternStartPoint, patternEndPoint, patternParams);
      setPoints(patternPoints);
    }
  }, [patternMode, patternStartPoint, patternEndPoint, patternParams]);

  // Auto recompute when key params change
  useEffect(() => {
    recompute();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, imgData, mode, mmPerPixel, feedSpeed, minSpacingMm, widthMinMm, widthMaxMm, sampleStepPx, threshold, contentObjects]);

  // Responsive sizing in canvas preview environment
  useEffect(() => {
    // ensure device pixel ratio crispness
    const dpr = window.devicePixelRatio || 1;
    const c = mainCanvasRef.current;
    if (!c) return;

    // Set canvas size
    c.width = Math.floor(canvasW * dpr);
    c.height = Math.floor(canvasH * dpr);
    c.style.width = `${canvasW}px`;
    c.style.height = `${canvasH}px`;

    // Set context transform
    const ctx = c.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Clear canvas to prevent artifacts
    ctx.clearRect(0, 0, canvasW, canvasH);
  }, [canvasW, canvasH]);

  // Prevent hydration mismatch by only rendering on client
  if (!isClient) {
    return (
      <div className="w-full min-h-screen bg-black text-white flex items-center justify-center">
        <div className="text-white/60">Loading...</div>
      </div>
    );
  }

  return (
    <div className="w-full min-h-screen bg-black text-white relative overflow-hidden">
      {/* Background gradient */}
      <div className="absolute inset-0 bg-gradient-to-br from-black via-gray-900/20 to-black pointer-events-none" />

      <div className="relative max-w-7xl mx-auto p-6 space-y-8">
        <header className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6">
          <div className="space-y-2">
            <h1 className="text-4xl lg:text-5xl font-bold tracking-tight bg-gradient-to-r from-white to-white/70 bg-clip-text text-transparent">
              FiberDrops
            </h1>
            <p className="text-white/60 text-lg">Draw 2D with a single tube → Synthesize & visualize 1D droplet schedule</p>
          </div>
          <div className="flex items-center gap-6">
            {/* ESP32 Connection Panel */}
            <div className="bg-black/40 border border-white/10 rounded-xl p-4 flex items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-white/70 text-sm font-medium">ESP32 IP:</span>
                <input
                  type="text"
                  className="input-field w-32 text-center text-sm"
                  placeholder="192.168.0.x"
                  value={espIp}
                  onChange={(e) => setEspIp(e.target.value.trim())}
                />
              </div>
              {wsStatus !== "connected" ? (
                <button
                  onClick={connectWs}
                  disabled={wsStatus === "connecting"}
                  className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${wsStatus === "connecting" ? 'bg-white/10 text-white/50 border-white/10 cursor-not-allowed' : 'bg-white/20 text-white border-white/30 hover:bg-white/30'}`}
                >{wsStatus === "connecting" ? 'Connecting…' : 'Connect'}</button>
              ) : (
                <button
                  onClick={disconnectWs}
                  className="px-4 py-2 rounded-lg text-sm font-medium bg-white/10 text-white/80 border border-white/20 hover:bg-white/20 transition-colors"
                >Disconnect</button>
              )}
              <div className={`text-xs px-3 py-1 rounded-full font-medium ${wsStatus === 'connected' ? 'bg-emerald-600/30 text-emerald-200' : wsStatus === 'connecting' ? 'bg-yellow-600/30 text-yellow-200' : 'bg-white/10 text-white/60'}`}>
                {wsStatus === 'connected' ? `Connected: ${espIp}` : wsStatus === 'connecting' ? 'Connecting...' : 'No device'}
              </div>
            </div>
          </div>
        </header>

        {/* Main Layout */}
        <div className="flex gap-6">
          {/* Left Sidebar - Controls */}
          <div className="w-64 flex-shrink-0 space-y-6">
            <section className="control-panel">
              <h2 className="section-title">
                <div className="w-2 h-2 bg-white/60 rounded-full" />
                Tools & Settings
              </h2>

              {/* Content Editing Controls */}
              {viewMode === 'content' && (
                <div className="space-y-6 mb-6">
                  {/* Tool Selection */}
                  <div>
                    <label className="block text-sm font-medium text-white/80 mb-3">Tools</label>
                    <p className="text-xs text-white/50 mb-3">
                      {toolMode === 'select' ? 'Select mode: Click objects to select and edit' :
                        toolMode === 'line' || toolMode === 'arrow' ? 'Insert mode: Drag to draw line/arrow' :
                          'Insert mode: Click to create new object'}
                    </p>
                    <div className="grid grid-cols-6 gap-2">
                      {/* Hidden file input for image upload */}
                      <input
                        ref={imageInputRef}
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const file = e.target.files && e.target.files[0];
                          if (file) handleImageUpload(file);
                          if (e.target) e.target.value = '';
                        }}
                      />
                      {[
                        { id: 'select', label: 'Select', icon: '↖' },
                        { id: 'image', label: 'Image', icon: '🖼️', isUpload: true },
                        { id: 'text', label: 'Text', icon: 'T' },
                        { id: 'rectangle', label: 'Rect', icon: '▭' },
                        { id: 'circle', label: 'Circle', icon: '○' },
                        { id: 'line', label: 'Line', icon: '—' },
                        { id: 'arrow', label: 'Arrow', icon: '→' }
                      ].map(tool => (
                        <button
                          key={tool.id}
                          onClick={() => {
                            if (tool.isUpload) {
                              // Image upload: trigger file input
                              imageInputRef.current?.click();
                            } else {
                              setToolMode(tool.id);
                              if (tool.id === 'select') {
                                // Select mode: clear selection to allow clicking on any object
                                setSelectedObjectId(null);
                              } else {
                                // Insert mode: find and select the first object of this type
                                const firstObjectOfType = contentObjects.find(obj => obj.type === tool.id);
                                if (firstObjectOfType) {
                                  setSelectedObjectId(firstObjectOfType.id);
                                } else {
                                  // If no object of this type exists, clear selection
                                  setSelectedObjectId(null);
                                }
                              }
                            }
                          }}
                          className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center justify-center ${toolMode === tool.id || (tool.id === 'select' && selectedObjectId && contentObjects.find(obj => obj.id === selectedObjectId))
                            ? 'bg-white/20 text-white border border-white/30'
                            : 'bg-black/40 text-white/60 border border-white/10 hover:bg-black/60 hover:text-white/80'
                            }`}
                          title={tool.label}
                        >
                          {tool.icon}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Segment Grid Display Toggle */}
                  {points.length >= 2 && (
                    <div className="mt-4 flex items-center gap-4">
                      <label className="flex items-center gap-2 text-sm text-white/70 cursor-pointer">
                        <input
                          type="checkbox"
                          className="accent-blue-500"
                          checked={showPathGrid}
                          onChange={(e) => setShowPathGrid(e.target.checked)}
                        />
                        Show segment grid
                      </label>
                      <span className="text-white/50 text-xs">
                        {pathSegmentLengths.length > 0 ? `${pathSegmentLengths.length} segments` : ''}
                      </span>
                    </div>
                  )}

                  {/* Object Properties */}
                  {selectedObjectId && contentObjects.find(obj => obj.id === selectedObjectId) && (
                    <div className="border-t border-white/10 pt-4">
                      <h4 className="text-sm font-medium text-white/80 mb-3">Object Properties</h4>
                      {(() => {
                        const selectedObj = contentObjects.find(obj => obj.id === selectedObjectId);
                        if (!selectedObj) return null;

                        const updateObject = (updates) => {
                          console.log('updateObject called:', updates);
                          setContentObjects(prev => prev.map(obj =>
                            obj.id === selectedObjectId ? { ...obj, ...updates } : obj
                          ));
                        };

                        return (
                          <div className="space-y-4">
                            {/* Text Properties */}
                            {selectedObj.type === 'text' && (
                              <>
                                <div>
                                  <label className="block text-xs font-medium text-white/70 mb-1">Text Content</label>
                                  <input
                                    type="text"
                                    className="input-field w-full text-sm"
                                    value={selectedObj.text}
                                    onChange={(e) => updateObject({ text: e.target.value })}
                                  />
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Font Size</label>
                                    <input
                                      type="number"
                                      className="input-field w-full text-sm"
                                      value={selectedObj.fontSize}
                                      onChange={(e) => updateObject({ fontSize: parseInt(e.target.value) })}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Font Weight</label>
                                    <select
                                      className="input-field w-full text-sm"
                                      value={selectedObj.fontWeight}
                                      onChange={(e) => updateObject({ fontWeight: e.target.value })}
                                    >
                                      <option value="normal">Normal</option>
                                      <option value="bold">Bold</option>
                                      <option value="lighter">Light</option>
                                    </select>
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-white/70 mb-1">Text Alignment</label>
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => updateObject({ textAlign: 'left' })}
                                      className={`px-3 py-1 rounded text-sm ${selectedObj.textAlign === 'left'
                                        ? 'bg-white/20 text-white'
                                        : 'bg-black/40 text-white/60 hover:bg-black/60'
                                        }`}
                                    >
                                      L
                                    </button>
                                    <button
                                      onClick={() => updateObject({ textAlign: 'center' })}
                                      className={`px-3 py-1 rounded text-sm ${selectedObj.textAlign === 'center'
                                        ? 'bg-white/20 text-white'
                                        : 'bg-black/40 text-white/60 hover:bg-black/60'
                                        }`}
                                    >
                                      C
                                    </button>
                                    <button
                                      onClick={() => updateObject({ textAlign: 'right' })}
                                      className={`px-3 py-1 rounded text-sm ${selectedObj.textAlign === 'right'
                                        ? 'bg-white/20 text-white'
                                        : 'bg-black/40 text-white/60 hover:bg-black/60'
                                        }`}
                                    >
                                      R
                                    </button>
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-white/70 mb-1">Text Color</label>
                                  <input
                                    type="color"
                                    className="w-full h-8 rounded border border-white/20"
                                    value={selectedObj.color}
                                    onChange={(e) => updateObject({ color: e.target.value })}
                                  />
                                </div>
                              </>
                            )}

                            {/* Image Properties */}
                            {selectedObj.type === 'image' && (
                              <>
                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Opacity</label>
                                    <input
                                      type="range"
                                      min="0"
                                      max="1"
                                      step="0.1"
                                      className="w-full"
                                      value={selectedObj.opacity || 1.0}
                                      onChange={(e) => updateObject({ opacity: parseFloat(e.target.value) })}
                                    />
                                    <div className="text-xs text-white/50 text-center">
                                      {Math.round((selectedObj.opacity || 1.0) * 100)}%
                                    </div>
                                  </div>
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Brightness</label>
                                    <input
                                      type="range"
                                      min="0"
                                      max="2"
                                      step="0.1"
                                      className="w-full"
                                      value={selectedObj.brightness || 1.0}
                                      onChange={(e) => updateObject({ brightness: parseFloat(e.target.value) })}
                                    />
                                    <div className="text-xs text-white/50 text-center">
                                      {Math.round((selectedObj.brightness || 1.0) * 100)}%
                                    </div>
                                  </div>
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-white/70 mb-1">Contrast</label>
                                  <input
                                    type="range"
                                    min="0"
                                    max="2"
                                    step="0.1"
                                    className="w-full"
                                    value={selectedObj.contrast || 1.0}
                                    onChange={(e) => updateObject({ contrast: parseFloat(e.target.value) })}
                                  />
                                  <div className="text-xs text-white/50 text-center">
                                    {Math.round((selectedObj.contrast || 1.0) * 100)}%
                                  </div>
                                </div>
                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Width</label>
                                    <input
                                      type="number"
                                      className="input-field w-full text-sm"
                                      value={Math.round(selectedObj.width)}
                                      onChange={(e) => updateObject({ width: parseInt(e.target.value) })}
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-xs font-medium text-white/70 mb-1">Height</label>
                                    <input
                                      type="number"
                                      className="input-field w-full text-sm"
                                      value={Math.round(selectedObj.height)}
                                      onChange={(e) => updateObject({ height: parseInt(e.target.value) })}
                                    />
                                  </div>
                                </div>
                              </>
                            )}

                            {/* Shape Properties (Rectangle & Circle) */}
                            {(selectedObj.type === 'rectangle' || selectedObj.type === 'circle') && (
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Grayscale (10 levels): L{Math.round(((selectedObj.grayscaleValue || 0) * 10))}
                                </label>
                                <input
                                  type="range"
                                  min={0}
                                  max={10}
                                  step={1}
                                  value={Math.round((selectedObj.grayscaleValue || 0) * 10)}
                                  onChange={(e) => {
                                    const lv = parseInt(e.target.value);
                                    const clamped = Math.max(0, Math.min(10, isNaN(lv) ? 0 : lv));
                                    updateObject({ grayscaleValue: clamped / 10 });
                                  }}
                                  className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                                />
                                <div className="flex justify-between text-xs text-white/40 mt-1">
                                  <span>Light</span>
                                  <span>Dark</span>
                                </div>
                              </div>
                            )}

                            {/* Line Properties */}
                            {selectedObj.type === 'line' && (
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Line Width: {selectedObj.strokeWidth || 2}px
                                </label>
                                <input
                                  type="range"
                                  min={1}
                                  max={10}
                                  step={1}
                                  value={selectedObj.strokeWidth || 2}
                                  onChange={(e) => updateObject({ strokeWidth: parseInt(e.target.value) })}
                                  className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                                />
                              </div>
                            )}

                            {/* Arrow Properties */}
                            {selectedObj.type === 'arrow' && (
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Line Width: {selectedObj.strokeWidth || 2}px
                                </label>
                                <input
                                  type="range"
                                  min={1}
                                  max={10}
                                  step={1}
                                  value={selectedObj.strokeWidth || 2}
                                  onChange={(e) => updateObject({ strokeWidth: parseInt(e.target.value) })}
                                  className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                                />
                              </div>
                            )}


                            {/* Size Properties */}
                            <div className="grid grid-cols-2 gap-4">
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Width: {pxToMm(selectedObj.width, mmPerPixel).toFixed(1)}mm
                                </label>
                                <input
                                  type="number"
                                  step="0.1"
                                  className="input-field w-full text-sm"
                                  value={pxToMm(selectedObj.width, mmPerPixel)}
                                  onChange={(e) => updateObject({ width: Math.round(mmToPx(parseFloat(e.target.value), mmPerPixel)) })}
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Height: {pxToMm(selectedObj.height, mmPerPixel).toFixed(1)}mm
                                </label>
                                <input
                                  type="number"
                                  step="0.1"
                                  className="input-field w-full text-sm"
                                  value={pxToMm(selectedObj.height, mmPerPixel)}
                                  onChange={(e) => updateObject({ height: Math.round(mmToPx(parseFloat(e.target.value), mmPerPixel)) })}
                                />
                              </div>
                            </div>

                            {/* Position Properties */}
                            <div className="grid grid-cols-2 gap-4">
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  X Position: {pxToMm(selectedObj.x, mmPerPixel).toFixed(1)}mm
                                </label>
                                <input
                                  type="number"
                                  step="0.1"
                                  className="input-field w-full text-sm"
                                  value={pxToMm(selectedObj.x, mmPerPixel)}
                                  onChange={(e) => updateObject({ x: Math.round(mmToPx(parseFloat(e.target.value), mmPerPixel)) })}
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-white/70 mb-1">
                                  Y Position: {pxToMm(selectedObj.y, mmPerPixel).toFixed(1)}mm
                                </label>
                                <input
                                  type="number"
                                  step="0.1"
                                  className="input-field w-full text-sm"
                                  value={pxToMm(selectedObj.y, mmPerPixel)}
                                  onChange={(e) => updateObject({ y: Math.round(mmToPx(parseFloat(e.target.value), mmPerPixel)) })}
                                />
                              </div>
                            </div>

                            {/* Rotation */}
                            <div>
                              <label className="block text-xs font-medium text-white/70 mb-1">
                                Rotation: {selectedObj.rotation}°
                              </label>
                              <input
                                type="range"
                                min={-180}
                                max={180}
                                step={5}
                                value={selectedObj.rotation}
                                onChange={(e) => updateObject({ rotation: parseInt(e.target.value) })}
                                className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                              />
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Global Settings */}
                  <div className="border-t border-white/10 pt-4">
                    <h4 className="text-sm font-medium text-white/80 mb-3">Global Settings</h4>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-white/70 mb-1">
                          Tube Length (Canvas → Physical): {canvasTubeLengthCm} cm
                        </label>
                        <input
                          type="number"
                          className="input-field w-full text-sm"
                          value={canvasTubeLengthCm}
                          min={1}
                          max={1000}
                          step={1}
                          onChange={(e) => {
                            const v = parseInt(e.target.value || '0');
                            setCanvasTubeLengthCm(clamp(isNaN(v) ? 30 : v, 1, 1000));
                          }}
                          title="Tube length in centimeters (integers only)"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-white/70 mb-1">
                          Brightness: {contentBrightness.toFixed(1)}
                        </label>
                        <input
                          type="range"
                          min={0.1}
                          max={2.0}
                          step={0.1}
                          value={contentBrightness}
                          onChange={(e) => setContentBrightness(parseFloat(e.target.value))}
                          className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-white/70 mb-1">
                          Contrast: {contentContrast.toFixed(1)}
                        </label>
                        <input
                          type="range"
                          min={0.5}
                          max={2.0}
                          step={0.1}
                          value={contentContrast}
                          onChange={(e) => setContentContrast(parseFloat(e.target.value))}
                          className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Path Pattern Controls */}
              {viewMode === 'path' && (
                <div className="space-y-6 mb-6">
                  {/* Pattern Mode Toggle */}
                  <div>
                    <label className="block text-sm font-medium text-white/80 mb-3">Path Mode</label>
                    <div className="flex bg-black/40 rounded-xl p-1 border border-white/10">
                      <button
                        onClick={() => setPatternMode(false)}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${!patternMode
                          ? 'bg-white/20 text-white shadow-lg'
                          : 'text-white/60 hover:text-white/80'
                          }`}
                      >
                        Manual Points
                      </button>
                      <button
                        onClick={() => setPatternMode(true)}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${patternMode
                          ? 'bg-white/20 text-white shadow-lg'
                          : 'text-white/60 hover:text-white/80'
                          }`}
                      >
                        Pattern Areas
                      </button>
                    </div>
                  </div>

                  {/* Path Length Configuration */}
                  {!patternMode && (
                    <div className="space-y-4 p-4 bg-blue-900/20 rounded-lg border border-blue-400/20">
                      <h4 className="text-blue-100 font-medium mb-3">Path Length Configuration</h4>

                      {/* Total Length & Controls */}
                      <div className="flex items-center gap-4">
                        <div className="flex-1">
                          <label className="block text-xs font-medium text-blue-200 mb-1">
                            Total Tube Length
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              className="input-field w-20 text-center"
                              value={editingTotalLength !== null ? editingTotalLength : canvasTubeLengthCm}
                              min={1}
                              max={1000}
                              step={1}
                              onChange={(e) => {
                                const value = e.target.value;
                                setEditingTotalLength(value);
                              }}
                              onFocus={(e) => {
                                setEditingTotalLength(e.target.value);
                              }}
                              onBlur={(e) => {
                                const value = e.target.value;
                                if (value === '' || isNaN(parseInt(value))) {
                                  setCanvasTubeLengthCm(30);
                                } else {
                                  const v = parseInt(value);
                                  setCanvasTubeLengthCm(clamp(v, 1, 1000));
                                }
                                setEditingTotalLength(null);
                              }}
                            />
                            <span className="text-white/60 text-sm">cm</span>
                          </div>
                        </div>
                        <div className="flex flex-col gap-2">
                          <label className="flex items-center gap-2 text-white/80 text-xs">
                            <input
                              type="checkbox"
                              className="accent-blue-500"
                              checked={showPathGrid}
                              onChange={(e) => setShowPathGrid(e.target.checked)}
                            />
                            Show grid
                          </label>
                        </div>
                      </div>

                      {/* Segment List */}
                      {points.length >= 2 && (
                        <div>
                          <label className="block text-xs font-medium text-blue-200 mb-2">
                            Segments (Point Pairs)
                          </label>
                          <div className="space-y-2 max-h-48 overflow-y-auto">
                            {pathSegmentLengths.map((length, idx) => (
                              <div key={idx} className="flex items-center gap-2 text-sm">
                                <span className="text-white/60 w-24">Seg {idx + 1} (P{idx}→P{idx + 1}):</span>
                                <input
                                  type="number"
                                  className="input-field w-16 text-center text-xs"
                                  value={editingSegmentLengths[idx] !== undefined ? editingSegmentLengths[idx] : length.toFixed(0)}
                                  min={1}
                                  max={1000}
                                  step={1}
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    setEditingSegmentLengths(prev => ({ ...prev, [idx]: value }));
                                  }}
                                  onFocus={(e) => {
                                    setEditingSegmentLengths(prev => ({ ...prev, [idx]: e.target.value }));
                                  }}
                                  onBlur={(e) => {
                                    const value = e.target.value;
                                    if (value === '' || isNaN(parseFloat(value))) {
                                      // Restore to previous value
                                      const newLengths = [...pathSegmentLengths];
                                      newLengths[idx] = Math.max(1, length);
                                      setPathSegmentLengths(newLengths);
                                    } else {
                                      const newLength = parseFloat(value);
                                      if (newLength > 0) {
                                        const newLengths = [...pathSegmentLengths];
                                        // Always round to 1cm increments
                                        const snappedLength = Math.round(newLength);
                                        newLengths[idx] = Math.max(1, snappedLength);
                                        setPathSegmentLengths(newLengths);
                                      }
                                    }
                                    // Clear editing state
                                    setEditingSegmentLengths(prev => {
                                      const next = { ...prev };
                                      delete next[idx];
                                      return next;
                                    });
                                  }}
                                />
                                <span className="text-white/40 text-xs">cm</span>
                              </div>
                            ))}
                          </div>

                          {/* Total Length Check */}
                          <div className="mt-3 pt-3 border-t border-blue-400/20">
                            <div className="flex items-center justify-between text-sm">
                              <span className="text-blue-200">Total:</span>
                              <span className={`font-medium ${Math.abs(pathSegmentLengths.reduce((sum, len) => sum + len, 0) - canvasTubeLengthCm) < 0.1
                                ? 'text-green-400'
                                : 'text-yellow-400'
                                }`}>
                                {pathSegmentLengths.reduce((sum, len) => sum + len, 0).toFixed(1)} cm
                                {Math.abs(pathSegmentLengths.reduce((sum, len) => sum + len, 0) - canvasTubeLengthCm) < 0.1 ? ' ✓' : ' ⚠'}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Pattern Type Selection */}
                  {patternMode && (
                    <div>
                      <label className="block text-sm font-medium text-white/80 mb-3">Pattern Type</label>
                      <div className="grid grid-cols-1 gap-2">
                        <button
                          onClick={() => setSelectedPatternType('parallel')}
                          className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${selectedPatternType === 'parallel'
                            ? 'bg-white/20 text-white border border-white/30'
                            : 'bg-black/40 text-white/60 border border-white/10 hover:bg-black/60 hover:text-white/80'
                            }`}
                        >
                          <div className="flex items-center gap-2">
                            <span>||</span>
                            <span>Parallel</span>
                          </div>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Pattern Parameters */}
                  {patternMode && (
                    <div className="border-t border-white/10 pt-4">
                      <h4 className="text-sm font-medium text-white/80 mb-3">Pattern Parameters</h4>
                      <div className="space-y-4">
                        {/* Orientation */}
                        <div>
                          <label className="block text-xs font-medium text-white/70 mb-1">Orientation</label>
                          <div className="flex bg-black/40 rounded-xl p-1 border border-white/10 w-fit">
                            <button
                              onClick={() => setPatternParams(prev => ({ ...prev, orientation: 'vertical' }))}
                              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all duration-200 ${patternParams.orientation === 'vertical' ? 'bg-white/20 text-white' : 'text-white/60 hover:text-white/80'}`}
                            >Vertical</button>
                            <button
                              onClick={() => setPatternParams(prev => ({ ...prev, orientation: 'horizontal' }))}
                              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all duration-200 ${patternParams.orientation === 'horizontal' ? 'bg-white/20 text-white' : 'text-white/60 hover:text-white/80'}`}
                            >Horizontal</button>
                          </div>
                        </div>
                        {/* Instructions */}
                        <div className="text-xs text-white/60 bg-black/20 p-3 rounded-lg">
                          <p>1. Click on the canvas to set the start point</p>
                          <p>2. Click again to set the end point</p>
                          <p>3. Adjust parameters to generate the pattern</p>
                          <p>4. Yellow dots are control points, white line is the tube</p>
                          {selectedPatternType === 'zigzag' && <p>5. Zigzag: Alternating folds up and down</p>}
                          {selectedPatternType === 'parallel' && <p>5. Parallel: Divide between start and end by fold count and alternate top/bottom</p>}
                          {selectedPatternType === 'wave' && <p>5. Wave: Sinusoidal pattern</p>}
                        </div>

                        {/* Fold Count (for parallel pattern only) */}
                        {selectedPatternType === 'parallel' && (
                          <div>
                            <label className="block text-xs font-medium text-white/70 mb-1">
                              Folds: {patternParams.topFolds}
                            </label>
                            <input
                              type="range"
                              min={1}
                              max={20}
                              step={1}
                              value={patternParams.topFolds}
                              onChange={(e) => setPatternParams(prev => ({ ...prev, topFolds: parseInt(e.target.value) }))}
                              className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                            />
                            <div className="mt-3 grid grid-cols-2 gap-2">
                              <button
                                onClick={() => {
                                  // Build parallel path with fixed 15cm margins
                                  if (!patternStartPoint || !patternEndPoint) return;
                                  const pts = generateParallelWithMargins(patternStartPoint, patternEndPoint, patternParams, mmPerPixel, physicalUnits);
                                  setPoints(pts);
                                }}
                                className="px-3 py-2 rounded bg-white/10 text-white/80 border border-white/20 hover:bg-white/20 text-xs"
                              >
                                Apply 15cm Margins
                              </button>
                              {/* 30本生成ボタンは削除 */}
                            </div>
                          </div>
                        )}

                        {/* Tube Spacing (Physical) */}
                        <div>
                          <label className="block text-xs font-medium text-white/70 mb-1">
                            Tube Spacing: {physicalPatternParams.tubeSpacingMm.toFixed(1)}mm
                          </label>
                          <input
                            type="range"
                            min={0.5}
                            max={10}
                            step={0.1}
                            value={physicalPatternParams.tubeSpacingMm}
                            onChange={(e) => setPhysicalPatternParams(prev => ({ ...prev, tubeSpacingMm: parseFloat(e.target.value) }))}
                            className="w-full h-2 bg-black/40 rounded-lg appearance-none cursor-pointer slider"
                          />
                        </div>
                        {/* Remove wave-specific params */}
                      </div>
                    </div>
                  )}
                </div>
              )}

            </section>

          </div>
          {importedSteps && importedSteps.length > 0 && (
            <div className="text-xs text-white/60 mb-2">
              Imported: {importedMeta?.name || 'unnamed'} • Steps: {importedSteps.length}{importedMeta?.note ? ` • ${importedMeta.note}` : ''}
            </div>
          )}

          {/* Right Side - Canvas */}
          <div className="flex-1 space-y-6">
            <section className="canvas-container">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-6">
                  <div className="flex items-center gap-3">
                    <div className="w-3 h-3 bg-white/60 rounded-full" />
                    <h3 className="text-lg font-semibold text-white/90">
                      {viewMode === 'content' ? 'Content Editor' : viewMode === 'path' ? 'Path Editor' : 'Display View'}
                    </h3>
                  </div>

                  {/* Mode Switcher */}
                  <div className="flex items-center gap-2">
                    <span className="text-white/60 text-sm font-medium">Mode:</span>
                    <div className="flex bg-black/40 rounded-xl p-1 border border-white/10">
                      <button
                        onClick={() => setViewMode('content')}
                        className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${viewMode === 'content'
                          ? 'bg-white/20 text-white shadow-lg'
                          : 'text-white/60 hover:text-white/80'
                          }`}
                      >
                        Content
                      </button>
                      <button
                        onClick={() => setViewMode('path')}
                        className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${viewMode === 'path'
                          ? 'bg-white/20 text-white shadow-lg'
                          : 'text-white/60 hover:text-white/80'
                          }`}
                      >
                        Path
                      </button>
                      <button
                        onClick={() => setViewMode('display')}
                        className={`px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 ${viewMode === 'display'
                          ? 'bg-white/20 text-white shadow-lg'
                          : 'text-white/60 hover:text-white/80'
                          }`}
                      >
                        Display
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  {/* Quick WS Actions */}
                  <div className="flex items-center gap-2">
                    {/* Hidden file input for import */}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/json"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const file = e.target.files && e.target.files[0];
                        if (file) handleImportJsonFile(file);
                        if (e.target) e.target.value = '';
                      }}
                    />
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg bg-white/10 text-white/80 border border-white/20 hover:bg-white/20 text-sm font-medium transition-colors"
                      title="Import pattern JSON"
                    >
                      Import JSON
                    </button>
                    <button
                      onClick={sendImportedPattern}
                      disabled={!importedSteps || importedSteps.length === 0}
                      className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${(!importedSteps || importedSteps.length === 0) ? 'bg-white/10 text-white/40 border-white/10 cursor-not-allowed' : 'bg-white/20 text-white border-white/30 hover:bg-white/30'}`}
                      title="Send imported steps to device"
                    >
                      Send Imported
                    </button>
                    <button
                      onClick={sendClear}
                      className="px-4 py-2 rounded-lg bg-white/10 text-white/80 border border-white/20 hover:bg-white/20 text-sm font-medium transition-colors"
                      title="Clear pattern buffer"
                    >
                      Clear
                    </button>
                    <button
                      onClick={sendPattern}
                      className="px-4 py-2 rounded-lg bg-white/20 text-white border border-white/30 hover:bg-white/30 text-sm font-medium transition-colors"
                      title="Send pattern to device"
                    >
                      Send Pattern
                    </button>
                    {/* Execute button removed to simplify flow (Import/Send/Start) */}
                    <button
                      onClick={sendStart}
                      className="px-4 py-2 rounded-lg bg-emerald-600/40 text-emerald-100 border border-emerald-400/30 hover:bg-emerald-600/60 text-sm font-medium transition-colors"
                      title="Start pattern execution"
                    >
                      Start
                    </button>
                    <button
                      onClick={sendStop}
                      className="px-4 py-2 rounded-lg bg-rose-600/40 text-rose-100 border border-rose-400/30 hover:bg-rose-600/60 text-sm font-medium transition-colors"
                      title="Stop pattern execution"
                    >
                      Stop
                    </button>
                  </div>
                </div>
              </div>
              <div className="text-sm text-white/60 mb-4">
                {viewMode === 'content' && 'Select tools to add objects • Click to select/drag • Double-click text to edit • Right-click to delete'}
                {viewMode === 'path' && (
                  patternMode
                    ? 'Click to create pattern area • Drag to move • Right-click to delete'
                    : 'Click to add points • Drag to move • Right-click to delete'
                )}
                {viewMode === 'display' && 'View the final droplet rendering result'}
              </div>
              <canvas
                ref={mainCanvasRef}
                width={canvasW}
                height={canvasH}
                onPointerDown={viewMode === 'path' || viewMode === 'content' ? onPointerDown : undefined}
                onPointerMove={viewMode === 'path' || viewMode === 'content' ? onPointerMove : undefined}
                onPointerUp={viewMode === 'path' || viewMode === 'content' ? onPointerUp : undefined}
                onPointerLeave={viewMode === 'path' || viewMode === 'content' ? onPointerLeave : undefined}
                onContextMenu={viewMode === 'path' || viewMode === 'content' ? onContextMenu : undefined}
                onDoubleClick={viewMode === 'content' ? onDoubleClick : undefined}
                className={`w-full rounded-xl bg-black/40 border border-white/10 select-none shadow-2xl ${viewMode === 'path' ? 'cursor-crosshair' :
                  viewMode === 'content' ? (toolMode === 'select' ? 'cursor-default' : 'cursor-crosshair') :
                    'cursor-default'
                  }`}
                style={{
                  touchAction: 'none',
                  cursor: resizeHandle ?
                    (resizeHandle.includes('nw') || resizeHandle.includes('se') ? 'nw-resize' :
                      resizeHandle.includes('ne') || resizeHandle.includes('sw') ? 'ne-resize' :
                        resizeHandle.includes('n') || resizeHandle.includes('s') ? 'ns-resize' :
                          'ew-resize') : undefined
                }}
              />

            </section>
          </div>
        </div>

        {/* Tube Visualization - Below main layout */}
        <section className="canvas-container mt-8">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="w-3 h-3 bg-white/60 rounded-full" />
              <h3 className="text-lg font-semibold text-white/90">Tube Visualization</h3>
            </div>
            <div className="flex items-center gap-4">
              <div className="metric-display">
                Straightened View
              </div>
              <div className="flex items-center gap-2">
                <span className="text-white/60 text-sm">Scale:</span>
                <input
                  type="range"
                  min="0.1"
                  max="5"
                  step="0.1"
                  value={tubeVisualizationScale}
                  onChange={(e) => setTubeVisualizationScale(parseFloat(e.target.value))}
                  className="w-20 h-2 bg-white/20 rounded-lg appearance-none cursor-pointer"
                />
                <span className="text-white/80 text-sm w-8">{tubeVisualizationScale.toFixed(1)}x</span>
              </div>
            </div>
          </div>
          <p className="text-sm text-white/60 mb-4">
            Straightened tube showing droplet flow from start to end (scroll horizontally to see full length)
          </p>
          <div className="relative overflow-x-auto border border-white/10 rounded-lg">
            <div className="inline-block">
              <canvas
                ref={tubeVisualizationRef}
                className="h-32 bg-black"
                style={{ touchAction: 'none', minWidth: '100%' }}
              />
            </div>
          </div>
        </section>

        {/* Display View - Calibration Only */}
        {viewMode === 'display' && (
          <section className="canvas-container mt-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-3 h-3 bg-white/60 rounded-full" />
              <h3 className="text-lg font-semibold text-white/90">Calibration</h3>
            </div>

            {/* Calibration Panel */}
            <div className="p-4 bg-purple-900/20 rounded-lg border border-purple-400/20">
              <h4 className="text-purple-100 font-medium mb-3">EHD Calibration Parameters</h4>
              <div className="grid grid-cols-2 gap-6">
                <div>
                  <h5 className="text-purple-200 text-sm font-medium mb-2">Dense (Level 10)</h5>
                  <div className="space-y-2">
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">CH0 (%)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseCh0}
                        min={0}
                        max={100}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseCh0: parseInt(e.target.value) || 0 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Duration Base (ms)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseDuration}
                        min={100}
                        max={10000}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseDuration: parseInt(e.target.value) || 100 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Resistance Factor</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseResistance}
                        min={0}
                        max={1}
                        step={0.001}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseResistance: parseFloat(e.target.value) || 0 }))}
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <h5 className="text-purple-200 text-sm font-medium mb-2">Sparse (Level 1)</h5>
                  <div className="space-y-2">
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">CH0 (%)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseCh0}
                        min={0}
                        max={100}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseCh0: parseInt(e.target.value) || 0 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Duration Base (ms)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseDuration}
                        min={100}
                        max={10000}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseDuration: parseInt(e.target.value) || 100 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Resistance Factor</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseResistance}
                        min={0}
                        max={1}
                        step={0.001}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseResistance: parseFloat(e.target.value) || 0 }))}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-purple-300 text-xs mb-1">CH1 (%) - Common</label>
                  <input
                    type="number"
                    className="input-field w-full text-sm"
                    value={calibrationParams.ch1}
                    min={0}
                    max={100}
                    onChange={(e) => setCalibrationParams(p => ({ ...p, ch1: parseInt(e.target.value) || 0 }))}
                  />
                </div>
                <div>
                  <label className="block text-purple-300 text-xs mb-1">Feed Speed (mm/s)</label>
                  <input
                    type="number"
                    className="input-field w-full text-sm"
                    value={calibrationParams.feedSpeed}
                    min={0.1}
                    max={100}
                    step={0.1}
                    onChange={(e) => setCalibrationParams(p => ({ ...p, feedSpeed: parseFloat(e.target.value) || 0.1 }))}
                  />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Direct Schedule Editor - Below Tube Visualization */}
        <section className="canvas-container mt-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="w-3 h-3 bg-white/60 rounded-full" />
              <h3 className="text-lg font-semibold text-white/90">Direct Schedule Editor</h3>
            </div>
            <div className="flex items-center gap-6">
              <label className="flex items-center gap-2 text-white/80 text-sm">
                <input
                  type="checkbox"
                  className="accent-white"
                  checked={useManualSchedule}
                  onChange={(e) => setUseManualSchedule(e.target.checked)}
                />
                Use manual schedule
              </label>
              <div className="flex items-center gap-2">
                <span className="text-white/60 text-sm">Length:</span>
                <input
                  type="number"
                  className="input-field w-20 text-center"
                  value={editingManualTubeLength !== null ? editingManualTubeLength : manualTubeLengthCm}
                  min={1}
                  max={1000}
                  step={1}
                  onChange={(e) => {
                    setEditingManualTubeLength(e.target.value);
                  }}
                  onFocus={(e) => {
                    setEditingManualTubeLength(e.target.value);
                  }}
                  onBlur={(e) => {
                    const value = e.target.value;
                    if (value === '' || isNaN(parseInt(value))) {
                      // Restore to previous value
                      setManualTubeLengthCm(manualTubeLengthCm);
                    } else {
                      const numValue = parseFloat(value);
                      if (!isNaN(numValue)) {
                        setManualTubeLengthCm(clamp(numValue, 1, 1000));
                      }
                    }
                    setEditingManualTubeLength(null);
                  }}
                  title="Tube length (cm)"
                />
                <span className="text-white/40 text-xs">cm</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-white/60 text-sm">Zoom:</span>
                <input
                  type="range"
                  min={0.5}
                  max={5}
                  step={0.1}
                  value={manualEditorZoom}
                  onChange={(e) => setManualEditorZoom(parseFloat(e.target.value))}
                  className="w-24 h-2 bg-white/20 rounded-lg appearance-none cursor-pointer"
                />
                <span className="text-white/80 text-sm w-10">{manualEditorZoom.toFixed(1)}x</span>
              </div>
              <button
                onClick={() => setShowCalibration(!showCalibration)}
                className="px-3 py-1 rounded bg-purple-600/40 text-purple-100 border border-purple-400/30 hover:bg-purple-600/60 text-xs"
              >
                {showCalibration ? 'Hide' : 'Show'} Calibration
              </button>
              <label className="flex items-center gap-2 text-white/80 text-sm">
                <input
                  type="checkbox"
                  className="accent-white"
                  checked={snapToGrid}
                  onChange={(e) => setSnapToGrid(e.target.checked)}
                />
                Snap to 1cm
              </label>
            </div>
          </div>
          <p className="text-sm text-white/60 mb-3">Click to add segment • Drag segment to move • Drag handles to resize • Right-click/Delete to remove • Density level 1-10</p>

          {/* Calibration Panel */}
          {showCalibration && (
            <div className="mb-4 p-4 bg-purple-900/20 rounded-lg border border-purple-400/20">
              <h4 className="text-purple-100 font-medium mb-3">EHD Calibration Parameters</h4>
              <div className="grid grid-cols-2 gap-6">
                <div>
                  <h5 className="text-purple-200 text-sm font-medium mb-2">Dense (Level 10)</h5>
                  <div className="space-y-2">
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">CH0 (%)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseCh0}
                        min={0}
                        max={100}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseCh0: parseInt(e.target.value) || 0 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Duration Base (ms)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseDuration}
                        min={100}
                        max={10000}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseDuration: parseInt(e.target.value) || 100 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Resistance Factor</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.denseResistance}
                        min={0}
                        max={1}
                        step={0.001}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, denseResistance: parseFloat(e.target.value) || 0 }))}
                      />
                    </div>
                  </div>
                </div>
                <div>
                  <h5 className="text-purple-200 text-sm font-medium mb-2">Sparse (Level 1)</h5>
                  <div className="space-y-2">
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">CH0 (%)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseCh0}
                        min={0}
                        max={100}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseCh0: parseInt(e.target.value) || 0 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Duration Base (ms)</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseDuration}
                        min={100}
                        max={10000}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseDuration: parseInt(e.target.value) || 100 }))}
                      />
                    </div>
                    <div>
                      <label className="block text-purple-300 text-xs mb-1">Resistance Factor</label>
                      <input
                        type="number"
                        className="input-field w-full text-sm"
                        value={calibrationParams.sparseResistance}
                        min={0}
                        max={1}
                        step={0.001}
                        onChange={(e) => setCalibrationParams(p => ({ ...p, sparseResistance: parseFloat(e.target.value) || 0 }))}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-purple-300 text-xs mb-1">CH1 (%) - Common</label>
                  <input
                    type="number"
                    className="input-field w-full text-sm"
                    value={calibrationParams.ch1}
                    min={0}
                    max={100}
                    onChange={(e) => setCalibrationParams(p => ({ ...p, ch1: parseInt(e.target.value) || 0 }))}
                  />
                </div>
                <div>
                  <label className="block text-purple-300 text-xs mb-1">Feed Speed (mm/s)</label>
                  <input
                    type="number"
                    className="input-field w-full text-sm"
                    value={calibrationParams.feedSpeed}
                    min={0.1}
                    max={100}
                    step={0.1}
                    onChange={(e) => setCalibrationParams(p => ({ ...p, feedSpeed: parseFloat(e.target.value) || 0.1 }))}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Segment Editor Panel */}
          {manualSelectedIdx >= 0 && manualSegments[manualSelectedIdx] && (
            <div className="mb-4 p-4 bg-white/5 rounded-lg border border-white/10">
              <h4 className="text-white/90 font-medium mb-3">Edit Segment {manualSelectedIdx + 1}</h4>

              {/* Position Controls */}
              <div className="mb-4">
                <div className="mb-3">
                  <label className="block text-white/70 text-sm mb-2">Start Position</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      className="input-field w-24 text-center"
                      value={manualSegments[manualSelectedIdx].startCm}
                      min={0}
                      max={manualTubeLengthCm}
                      step={snapToGrid ? 1 : 0.1}
                      onFocus={() => setIsEditingNumeric(true)}
                      onBlur={(e) => {
                        setIsEditingNumeric(false);
                        if (e.target.value === '') {
                          // Restore to previous value
                          const prevValue = manualSegments[manualSelectedIdx].startCm;
                          setManualSegments(arr => arr.map((seg, i) =>
                            i === manualSelectedIdx ? { ...seg, startCm: prevValue } : seg
                          ));
                        }
                      }}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === '') {
                          // Allow empty string for clearing
                          return;
                        }
                        const numValue = parseFloat(value);
                        if (!isNaN(numValue)) {
                          const currentEnd = manualSegments[manualSelectedIdx].endCm;
                          const minGap = snapToGrid ? 1 : 0.1;
                          const clampedStart = Math.min(numValue, currentEnd - minGap);

                          // 重複チェック
                          const newSegment = {
                            startCm: clampedStart,
                            endCm: currentEnd,
                            densityLevel: manualSegments[manualSelectedIdx].densityLevel
                          };
                          const hasOverlap = manualSegments.some((seg, i) =>
                            i !== manualSelectedIdx && segmentsOverlap(newSegment, seg)
                          );

                          if (!hasOverlap) {
                            setManualSegments(arr => arr.map((seg, i) =>
                              i === manualSelectedIdx ? { ...seg, startCm: clampedStart } : seg
                            ));
                          }
                        }
                      }}
                    />
                    <span className="text-white/40 text-sm">cm</span>
                  </div>
                </div>

                <div className="mb-3">
                  <label className="block text-white/70 text-sm mb-2">End Position</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      className="input-field w-24 text-center"
                      value={manualSegments[manualSelectedIdx].endCm}
                      min={manualSegments[manualSelectedIdx].startCm + (snapToGrid ? 1 : 0.1)}
                      max={manualTubeLengthCm}
                      step={snapToGrid ? 1 : 0.1}
                      onFocus={() => setIsEditingNumeric(true)}
                      onBlur={(e) => {
                        setIsEditingNumeric(false);
                        if (e.target.value === '') {
                          // Restore to previous value
                          const prevValue = manualSegments[manualSelectedIdx].endCm;
                          setManualSegments(arr => arr.map((seg, i) =>
                            i === manualSelectedIdx ? { ...seg, endCm: prevValue } : seg
                          ));
                        }
                      }}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (value === '') {
                          // Allow empty string for clearing
                          return;
                        }
                        const numValue = parseFloat(value);
                        if (!isNaN(numValue)) {
                          const currentStart = manualSegments[manualSelectedIdx].startCm;
                          const minGap = snapToGrid ? 1 : 0.1;
                          // Tube Lengthを超えないように制限
                          const maxEnd = manualTubeLengthCm;
                          const clampedEnd = Math.min(
                            Math.max(numValue, currentStart + minGap),
                            maxEnd
                          );

                          // 重複チェック
                          const newSegment = {
                            startCm: currentStart,
                            endCm: clampedEnd,
                            densityLevel: manualSegments[manualSelectedIdx].densityLevel
                          };
                          const hasOverlap = manualSegments.some((seg, i) =>
                            i !== manualSelectedIdx && segmentsOverlap(newSegment, seg)
                          );

                          if (!hasOverlap) {
                            setManualSegments(arr => arr.map((seg, i) =>
                              i === manualSelectedIdx ? { ...seg, endCm: clampedEnd } : seg
                            ));
                          }
                        }
                      }}
                    />
                    <span className="text-white/40 text-sm">cm</span>
                  </div>
                </div>

                <div className="text-center text-white/60 text-sm">
                  Length: {(manualSegments[manualSelectedIdx].endCm - manualSegments[manualSelectedIdx].startCm).toFixed(snapToGrid ? 0 : 1)}cm
                </div>
              </div>

              {/* Density and Actions */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-white/70 text-sm mb-2">Density Level: {manualSegments[manualSelectedIdx].densityLevel}</label>
                  <input
                    type="range"
                    className="w-full h-2 bg-white/20 rounded-lg appearance-none cursor-pointer"
                    min={1}
                    max={10}
                    step={1}
                    value={manualSegments[manualSelectedIdx].densityLevel}
                    onChange={(e) => {
                      const newLevel = parseInt(e.target.value);
                      setManualSegments(arr => arr.map((seg, i) =>
                        i === manualSelectedIdx ? { ...seg, densityLevel: newLevel } : seg
                      ));
                    }}
                  />
                  <div className="flex justify-between text-xs text-white/50 mt-1">
                    <span>1 (Sparse)</span>
                    <span>10 (Dense)</span>
                  </div>
                </div>

                <div className="flex items-end justify-end">
                  <button
                    className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm rounded"
                    onClick={() => {
                      setManualSegments(arr => arr.filter((_, i) => i !== manualSelectedIdx));
                      setManualSelectedIdx(-1);
                    }}
                  >
                    Delete Segment
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="relative overflow-x-auto border border-white/10 rounded-lg">
            <div className="inline-block">
              <canvas
                ref={manualEditorRef}
                className="h-24 bg-black select-none"
                style={{ touchAction: 'none', minWidth: '100%' }}
                onPointerDown={onManualPointerDown}
                onPointerMove={onManualPointerMove}
                onPointerUp={onManualPointerUp}
                onContextMenu={onManualContextMenu}
              />
            </div>
          </div>

          {/* Export and Validation */}
          {useManualSchedule && (
            <div className="mt-4 flex items-center justify-between">
              <div className="flex items-center gap-4">
                <button
                  onClick={() => {
                    const exportData = {
                      tubeLengthCm: manualTubeLengthCm,
                      segments: manualSegments,
                      ehdSteps: segmentsToEHDSteps(manualSegments, calibrationParams.feedSpeed, 50, calibrationParams, manualTubeLengthCm),
                      calibration: calibrationParams,
                      timestamp: new Date().toISOString()
                    };

                    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `tubedrop-pattern-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);

                    appendLog(`Exported pattern with ${manualSegments.length} segments`);
                  }}
                  className="px-4 py-2 bg-green-600/60 text-green-100 border border-green-400/40 hover:bg-green-600/80 text-sm rounded"
                >
                  Export JSON
                </button>

                <div className="text-white/60 text-sm">
                  {manualSegments.length} segments → {segmentsToEHDSteps(manualSegments, calibrationParams.feedSpeed, 50, calibrationParams, manualTubeLengthCm).length} steps
                </div>
              </div>

              <div className="text-white/40 text-xs">
                Feed Speed: {calibrationParams.feedSpeed}mm/s
              </div>
            </div>
          )}
        </section>

        {/* Offscreen */}
        <canvas ref={offscreenRef} style={{ display: "none" }} />

      </div>
    </div>
  );
}
