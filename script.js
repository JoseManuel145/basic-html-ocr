const $ = (id) => document.getElementById(id);
const video = $("video"), canvas = $("canvas"), preview = $("preview");
let currentBlob = null, stream = null;

// --- Configuración para modo "Stats juego" ---
const STATS_CONFIG = {
  threshold: 150, // Brillo mínimo (0-255) para aislar texto blanco/amarillo
};

function setImage(blob) {
  currentBlob = blob;
  if (preview.src) URL.revokeObjectURL(preview.src);
  preview.src = URL.createObjectURL(blob);
  preview.hidden = false;
  $("btnOcr").disabled = false;
  $("status").textContent = "";
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.hidden = true;
  $("btnShot").hidden = true;
  $("btnClose").hidden = true;
  $("btnCamera").hidden = false;
}

$("gallery").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) { stopCamera(); setImage(f); }
});

$("fallback").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) setImage(f);
});

function getClipboardImage(clipboardData) {
  if (!clipboardData) return null;
  const items = clipboardData.items || [];
  for (const item of items) {
    if (item.type && item.type.startsWith("image/")) {
      return item.getAsFile();
    }
  }
  const files = clipboardData.files || [];
  for (const file of files) {
    if (file.type && file.type.startsWith("image/")) return file;
  }
  return null;
}

document.addEventListener("paste", (e) => {
  const image = getClipboardImage(e.clipboardData);
  if (!image) return;
  e.preventDefault();
  stopCamera();
  setImage(image);
});

$("btnCamera").addEventListener("click", async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $("status").textContent = "No se puede abrir la cámara en vivo. Usa la opción de cámara del dispositivo.";
    $("fallbackLabel").hidden = false;
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
      audio: false,
    });
    video.srcObject = stream;
    video.hidden = false;
    $("btnShot").hidden = false;
    $("btnClose").hidden = false;
    $("btnCamera").hidden = true;
    $("status").textContent = "";
  } catch (err) {
    $("status").textContent = "No se pudo abrir la cámara: " + err.message;
    $("fallbackLabel").hidden = false;
  }
});

$("btnShot").addEventListener("click", () => {
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  canvas.toBlob((blob) => {
    setImage(blob);
    stopCamera();
  }, "image/jpeg", 0.95);
});

$("btnClose").addEventListener("click", stopCamera);

// Preprocesado estándar
async function preprocess(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  let scale = 1;
  const maxSide = Math.max(bmp.width, bmp.height);
  if (maxSide < 1500) scale = 1500 / maxSide;
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, c.width, c.height);

  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    d[i] = d[i + 1] = d[i + 2] = g;
    if (g < min) min = g;
    if (g > max) max = g;
  }
  const range = Math.max(max - min, 1);
  for (let i = 0; i < d.length; i += 4) {
    const v = ((d[i] - min) * 255) / range;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

// Recorte + binarización (texto negro sobre blanco) para Stats de juego
function cropAndBinarize(bmp, xStartPct, xEndPct, yStartPct, yEndPct, threshold, scale = 3) {
  const sx = Math.floor(bmp.width * xStartPct);
  const sy = Math.floor(bmp.height * yStartPct);
  const sw = Math.floor(bmp.width * (xEndPct - xStartPct));
  const sh = Math.floor(bmp.height * (yEndPct - yStartPct));

  const c = document.createElement("canvas");
  c.width = sw * scale;
  c.height = sh * scale;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);

  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    // Brillo máximo para capturar tanto blanco como amarillo brillante
    const val = Math.max(r, g, b);
    // Invertido: texto negro (0) sobre fondo blanco (255) para Tesseract
    const out = val >= threshold ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = out;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () => []);
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function splitLines(text) {
  return text.split("\n").map((l) => l.trim()).filter(Boolean);
}

// --- Lectura de dígitos por plantillas (tipografía fija del juego) ---
const GW = 8, GH = 12;
const DIGIT_TEMPLATES = [
  {"digit":"0","ratio":0.743,"grid":[2,8,9,9,9,9,8,2,7,9,9,8,8,8,9,6,8,8,2,0,0,2,8,8,9,7,0,0,0,0,6,8,9,6,0,0,0,0,6,8,9,7,0,0,0,0,6,9,9,7,0,0,0,0,7,9,9,7,0,0,0,0,7,9,9,7,0,0,0,0,7,9,9,9,4,1,1,3,8,8,7,9,9,8,8,9,9,6,2,8,9,9,9,9,7,2]},
  {"digit":"1","ratio":0.362,"grid":[0,0,3,6,9,9,7,2,2,7,9,9,9,9,9,7,7,9,9,9,9,9,9,8,1,4,4,5,8,9,9,8,0,0,0,0,6,9,9,9,0,0,0,0,6,9,9,9,0,0,0,0,6,9,9,9,0,0,0,0,6,9,9,9,0,0,0,0,7,9,9,9,0,0,0,0,6,9,9,8,0,0,0,0,6,9,9,8,0,0,0,0,3,8,9,5]},
  {"digit":"2","ratio":0.748,"grid":[2,7,9,9,9,9,8,3,7,9,8,7,7,9,9,7,9,8,2,0,0,2,8,8,8,7,0,0,0,0,7,9,5,8,3,3,3,5,9,8,3,9,9,9,9,9,9,6,7,9,8,6,6,6,5,1,8,8,1,0,0,0,0,0,9,8,0,0,0,0,0,0,9,9,3,1,0,0,0,0,7,9,9,8,8,8,8,5,2,7,9,9,9,9,9,7]},
  {"digit":"3","ratio":0.733,"grid":[2,7,9,9,9,9,8,2,7,9,9,8,8,8,9,7,9,8,2,0,1,2,8,8,9,6,0,0,0,0,7,9,3,1,0,1,2,4,9,8,0,0,3,9,9,9,9,7,0,0,3,7,7,9,9,7,2,1,0,0,0,3,9,8,9,6,0,0,0,0,7,9,9,9,3,1,1,3,8,8,8,9,9,9,8,9,9,7,2,8,9,9,9,9,7,2]},
  {"digit":"4","ratio":0.69,"grid":[0,0,1,6,8,1,0,0,0,0,4,9,7,0,0,0,0,1,8,9,3,0,0,0,0,5,9,8,0,0,0,0,2,9,9,4,0,0,0,0,6,9,9,1,2,5,2,0,9,9,9,7,8,9,8,3,9,9,9,9,9,9,9,9,2,4,5,5,8,9,8,4,0,0,0,0,4,9,4,0,0,0,0,0,4,9,4,0,0,0,0,0,2,8,2,0]},
  {"digit":"5","ratio":0.731,"grid":[2,7,9,9,9,9,9,6,8,9,8,8,8,8,8,5,9,8,2,1,1,1,1,0,9,7,0,0,0,0,0,0,9,9,4,2,2,1,0,0,7,9,9,9,9,9,7,2,2,7,7,7,7,8,9,6,3,2,0,0,0,2,8,8,9,6,0,0,0,0,7,9,9,9,3,1,1,3,8,9,7,9,9,8,8,9,9,7,2,8,9,9,9,9,8,2]},
  {"digit":"6","ratio":0.76,"grid":[0,0,1,7,7,0,0,0,0,0,5,9,6,0,0,0,0,1,8,9,2,0,0,0,0,5,9,7,0,0,0,0,1,8,9,8,3,3,1,0,5,9,9,9,9,9,8,2,8,9,8,6,6,8,9,6,9,8,1,0,0,2,9,8,9,7,0,0,0,0,8,9,9,8,2,0,0,2,9,8,8,9,8,7,7,8,9,6,2,8,9,9,9,9,8,2]},
  {"digit":"7","ratio":0.69,"grid":[3,9,9,9,8,8,8,6,2,7,8,8,9,9,9,7,0,0,1,0,6,9,9,4,0,0,0,0,7,9,7,1,0,0,0,3,9,9,2,0,0,0,1,8,9,6,0,0,0,0,4,9,8,2,0,0,0,0,8,9,5,0,0,0,0,6,9,8,1,0,0,0,2,9,9,4,0,0,0,0,6,9,7,1,0,0,0,0,8,9,3,0,0,0,0,0]},
  {"digit":"9","ratio":0.739,"grid":[3,8,9,9,9,9,8,2,8,9,8,6,7,8,9,7,9,8,1,0,0,1,8,9,9,6,0,0,0,0,7,9,9,9,4,2,2,4,8,8,7,9,9,9,9,9,9,6,1,6,7,7,9,9,9,3,0,0,0,0,5,9,7,0,0,0,0,0,8,9,3,0,0,0,0,3,9,7,0,0,0,0,1,8,9,4,0,0,0,0,2,9,6,1,0,0]},
  {"digit":"8","ratio":0.76,"grid":[3,8,9,9,9,9,8,2,8,9,8,9,7,8,9,7,9,8,8,9,2,1,8,9,9,6,9,7,0,0,7,9,9,9,9,8,3,4,8,8,7,9,9,9,9,9,9,6,8,9,8,7,9,9,9,6,9,8,1,0,5,9,9,8,9,7,0,0,8,9,8,9,9,8,2,3,9,7,9,8,8,9,8,8,9,8,9,6,2,8,9,9,9,9,8,2]}
];

function segmentDigits(bmp, [x0, x1], row) {
  const c = cropAndBinarize(bmp, x0, x1, row.y0, row.y1, 140, 4);
  const { width: w, height: h } = c;
  const d = c.getContext("2d").getImageData(0, 0, w, h).data;
  const ink = (x, y) => d[(y * w + x) * 4] < 128;
  const found = [];
  let start = -1, top = h, bottom = -1;
  for (let x = 0; x <= w; x++) {
    let has = false;
    for (let y = 0; x < w && y < h; y++)
      if (ink(x, y)) { has = true; top = Math.min(top, y); bottom = Math.max(bottom, y); }
    if (has && start < 0) start = x;
    if (!has && start >= 0) {
      found.push({ x: start, y: top, w: x - start, h: bottom - top + 1 });
      start = -1; top = h; bottom = -1;
    }
  }
  const tallest = Math.max(0, ...found.map((g) => g.h));
  const minHeight = Math.min(20, h * 0.15);
  return found.filter((g) => g.h >= 0.7 * tallest && g.h >= minHeight).map((g) => {
    const grid = [];
    for (let j = 0; j < GH; j++)
      for (let i = 0; i < GW; i++) {
        const xa = g.x + Math.floor((i * g.w) / GW), xb = g.x + Math.ceil(((i + 1) * g.w) / GW);
        const ya = g.y + Math.floor((j * g.h) / GH), yb = g.y + Math.ceil(((j + 1) * g.h) / GH);
        let on = 0;
        for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) if (ink(x, y)) on++;
        grid.push(on / ((xb - xa) * (yb - ya)));
      }
    return { grid, ratio: g.w / g.h };
  });
}

function readCell(bmp, col, row) {
  let out = "", doubt = false;
  for (const g of segmentDigits(bmp, col, row)) {
    const scores = DIGIT_TEMPLATES.map((t) => ({
      digit: t.digit,
      score: t.grid.reduce((sum, v, i) => sum + Math.abs(v / 9 - g.grid[i]), 0) / (GW * GH)
        + 0.3 * Math.abs(t.ratio - g.ratio),
    })).sort((a, b) => a.score - b.score);
    const score8 = scores.find((s) => s.digit === "8");
    const score2 = scores.find((s) => s.digit === "2");
    const match = score8.score <= 0.2 && score8.score <= score2.score + 0.03
      ? score8
      : score2.score <= 0.2 && score2.score < score8.score
        ? score2
        : scores[0];
    out += match.digit;
    // El 8 es sintético: siempre se marca para revisión
    if (match.digit === "8" || match.score > 0.2 || scores[1].score - scores[0].score < 0.03) doubt = true;
  }
  return !out || doubt ? out + "?" : out;
}

async function extractGameStats(blob, worker) {
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const { threshold } = STATS_CONFIG;

  $("status").textContent = "Localizando encabezados de estadísticas...";
  const headerScale = Math.min(2, 3000 / Math.max(bmp.width, bmp.height));
  const headerCanvas = cropAndBinarize(bmp, 0, 1, 0, 1, threshold, headerScale);
  await worker.setParameters({
    tessedit_pageseg_mode: "11",
    tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  });
  const headerRes = await worker.recognize(headerCanvas);

  const findHeader = (...targets) =>
    headerRes.data.words.find((w) => {
      const t = w.text.toUpperCase().replace(/[^A-Z]/g, "");
      return targets.some((target) =>
        levenshtein(t, target) <= 2 && t.length >= target.length - 2
      );
    });

  const hJugador = findHeader("JUGADOR", "PLAYER");
  const hPuntos = findHeader("PUNTOS", "SCORE");
  const hBajas = findHeader("BAJAS", "KILLS");
  const hMuertes = findHeader("MUERTES", "DEATHS");

  if (!hJugador || !hPuntos || !hBajas || !hMuertes) {
    throw new Error("No se detectaron los encabezados de jugador, puntos, bajas y muertes (PLAYER, SCORE, KILLS, DEATHS).");
  }

  const cw = headerCanvas.width;
  const ch = headerCanvas.height;
  const toXPct = (px) => px / cw;
  const toYPct = (py) => py / ch;
  const headers = [hJugador, hPuntos, hBajas, hMuertes];
  const headerBottomY = Math.max(...headers.map((h) => toYPct(h.bbox.y1)));
  const headerHeight = Math.max(...headers.map((h) => h.bbox.y1 - h.bbox.y0)) / ch;
  const startY = Math.min(1, headerBottomY + headerHeight * 0.5);
  const endY = 1;

  const cx = (h) => toXPct((h.bbox.x0 + h.bbox.x1) / 2);
  const cJ = cx(hJugador), cP = cx(hPuntos), cB = cx(hBajas), cM = cx(hMuertes);
  const playerEnd = (cJ + cP) / 2;
  const pointsKillsBoundary = (cP + cB) / 2;
  const killsDeathsBoundary = (cB + cM) / 2;
  const cols = {
    jugador: [Math.max(0, toXPct(hJugador.bbox.x0) - headerHeight * 0.5), playerEnd],
    puntos: [playerEnd, pointsKillsBoundary],
    bajas: [pointsKillsBoundary, killsDeathsBoundary],
    muertes: [killsDeathsBoundary, Math.min(1, cM + (cM - cB) / 2)],
  };

  $("status").textContent = "Buscando filas debajo de los encabezados...";
  const jCrop = cropAndBinarize(bmp, cols.jugador[0], cols.jugador[1], startY, endY, threshold, 2);
  await worker.setParameters({
    tessedit_pageseg_mode: "6",
    tessedit_char_whitelist: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ",
  });
  const jData = await worker.recognize(jCrop);

  const rows = jData.data.lines.map((l) => ({
    name: l.text.trim().replace(/\s+/g, " "),
    y0: startY + (l.bbox.y0 / jCrop.height) * (endY - startY),
    y1: startY + (l.bbox.y1 / jCrop.height) * (endY - startY),
  }))
    .filter((line) => line.name.length > 0)
    .map((line) => ({ text: line.name, y0: line.y0, y1: line.y1 }));
  if (!rows.length) {
    throw new Error("No se detectaron filas debajo del encabezado de jugador.");
  }

  const numCols = ["puntos", "bajas", "muertes"];
  const output = ["JUGADOR\tPUNTOS\tBAJAS\tMUERTES"];

  for (let i = 0; i < rows.length; i++) {
    $("status").textContent = `Extrayendo fila ${i + 1}/${rows.length}...`;
    const row = rows[i];
    const vals = [];
    const padY = (row.y1 - row.y0) * 0.25;
    for (const col of numCols) {
      vals.push(readCell(bmp, cols[col], {
        y0: Math.max(startY, row.y0 - padY),
        y1: Math.min(endY, row.y1 + padY),
      }));
    }

    output.push(`${row.text}\t${vals[0]}\t${vals[1]}\t${vals[2]}`);
  }

  return output.join("\n");
}

function cleanText(text) {
  const lines = text.split("\n").map((l) => l.trimEnd());
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

$("btnOcr").addEventListener("click", async () => {
  if (!currentBlob) return;
  $("btnOcr").disabled = true;
  $("status").textContent = "Preparando imagen...";
  let worker;
  const mode = $("psm").value;

  try {
    const lang = mode === "stats" ? "eng" : $("lang").value;
    worker = await Tesseract.createWorker(lang, 1, {
      logger: (m) => {
        if (m.status === "recognizing text" && mode !== "stats") {
          $("status").textContent = "Leyendo texto: " + Math.round(m.progress * 100) + "%";
        } else if (mode !== "stats") {
          $("status").textContent = "Cargando motor e idioma...";
        }
      },
    });

    let text = "";
    if (mode === "stats") {
      text = await extractGameStats(currentBlob, worker);
    } else {
      const input = await preprocess(currentBlob);
      await worker.setParameters({
        tessedit_pageseg_mode: mode,
        preserve_interword_spaces: "1",
      });
      const { data } = await worker.recognize(input);
      text = cleanText(data.text);
    }

    $("output").value = text;
    $("status").textContent = text ? "Listo." : "No se detectó texto.";
  } catch (err) {
    $("status").textContent = "Error: " + err.message;
  } finally {
    if (worker) await worker.terminate();
    $("btnOcr").disabled = false;
  }
});

$("btnCopy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("output").value);
  $("status").textContent = "Texto copiado.";
});

$("btnClear").addEventListener("click", () => {
  $("output").value = "";
  $("status").textContent = "";
});
