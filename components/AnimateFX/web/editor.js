// editor.js

let drawCanvas = document.getElementById('draw-canvas');
let drawCtx = drawCanvas.getContext('2d');
let bgCanvas = document.getElementById('background-canvas');
let bgCtx = bgCanvas.getContext('2d');

let drawing = false;

let frames = [];
let currentFrameIndex = -1;
let history = []; // история предыдущих кадров (макс. 3)

let currentTool = 'pencil';
let currentColor = '#000000';
let brushSize = 20; // начальный размер кисти
let playing = false;
let playInterval = null;
let previewGeneration = 0;
let fps = 10;
let fileBusy = false;
let initialized = false;

// Элементы управления
const addFrameBtn = document.getElementById('add-frame');
const deleteFrameBtn = document.getElementById('delete-frame');
const previewBtn = document.getElementById('preview-btn');
const saveBtn = document.getElementById('save-btn');
const pencilTool = document.getElementById('pencil-tool');
const eraserTool = document.getElementById('eraser-tool');
const sizeBtns = document.querySelectorAll('.size-btn');
const colorBtns = document.querySelectorAll('.color-btn');
const framesStrip = document.getElementById('frames-strip');
const saveModal = new bootstrap.Modal(document.getElementById('saveModal'));
const confirmSave = document.getElementById('confirm-save');
const modalTitleInput = document.getElementById('modal-title');
const frameBackgroundsInput = document.getElementById('frame-backgrounds-input');
const bgToggleBtn = document.getElementById('bg-toggle');
const inkBtn = document.querySelector('.color-btn.ink-color');

// Фон каждого кадра (#000000 / #ffffff), параллельно frames. Кадры
// прозрачные - фон только подкладывается под них (холст, миниатюры, а на
// сервере - сборка GIF). Начальные фоны - из json_script в editor.html,
// на сервер уходят через скрытое поле формы.
const BLACK = '#000000';
const WHITE = '#ffffff';
let frameBgs = [];

// ========== Вспомогательные функции ==========

// Цвет "чернил", который виден на данном фоне
function contrastColor(bg) {
    return bg === BLACK ? WHITE : BLACK;
}

function currentBg() {
    return frameBgs[currentFrameIndex] || WHITE;
}

function selectColor(color) {
    colorBtns.forEach(b => b.classList.toggle('active', b.dataset.color === color));
    currentColor = color;
}

// Фоны из json_script: ровно count штук, неизвестные и недостающие -
// fallback (белый для готовых мультов - так они рисовались до появления
// фонов; чёрный для нового мульта)
function readFrameBackgrounds(count, fallback) {
    let seed = [];
    try {
        seed = JSON.parse(document.getElementById('frame-backgrounds-data').textContent);
    } catch (e) { /* страница ошибки сохранения - фонов нет */ }
    if (!Array.isArray(seed)) seed = [];
    const result = [];
    for (let i = 0; i < count; i++) {
        result.push(seed[i] === BLACK || seed[i] === WHITE ? seed[i] : fallback);
    }
    return result;
}

// Показать фон текущего кадра: подложка холста (CSS-переменная в
// editor.css) и кнопка "чернил" в палитре - контрастный к фону цвет. Если
// кисть рисовала чернилами прошлого фона, она переходит на новые.
function applyBackground() {
    const bg = currentBg();
    const ink = contrastColor(bg);
    const oldInk = inkBtn.dataset.color;
    document.documentElement.style.setProperty('--canvas-bg', bg);
    inkBtn.dataset.color = ink;
    inkBtn.style.background = ink;
    inkBtn.title = ink === WHITE ? 'Белый' : 'Чёрный';
    selectColor(currentColor === oldInk || currentColor === bg ? ink : currentColor);
}

// Перекрасить чернила текущего кадра (from -> to, чёрное <-> белое) при
// смене его фона, чтобы рисунок остался виден. Цветные штрихи не трогаем;
// сглаженные края чернил - тот же RGB с меньшей альфой, их тоже красим.
function recolorInk(from, to) {
    const fromV = from === BLACK ? 0 : 255;
    const toV = to === BLACK ? 0 : 255;
    const image = drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height);
    const d = image.data;
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] !== 0 &&
            Math.abs(d[i] - fromV) <= 8 &&
            Math.abs(d[i + 1] - fromV) <= 8 &&
            Math.abs(d[i + 2] - fromV) <= 8) {
            d[i] = d[i + 1] = d[i + 2] = toV;
        }
    }
    drawCtx.putImageData(image, 0, 0);
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Не удалось открыть кадр'));
        img.src = src;
    });
}

// Сохранить текущее состояние drawCanvas в frames
function saveCurrentFrame() {
    if (currentFrameIndex >= 0 && currentFrameIndex < frames.length) {
        frames[currentFrameIndex] = drawCanvas.toDataURL();
    }
}

// ========== Миниатюры кадров ==========
// В полосе кадров - уменьшенные копии, а не сами кадры 3000x2000:
// браузер держит картинки распакованными (~24 МБ на кадр), и на длинном
// мульте полоса съедала гигабайты памяти - вкладка могла упасть вместе с
// нарисованным.
const THUMB_W = 120;
const THUMB_H = 80;
const thumbCache = new Map();  // кадр (dataURL) -> миниатюра (dataURL)
const thumbCanvas = document.createElement('canvas');
thumbCanvas.width = THUMB_W;
thumbCanvas.height = THUMB_H;
const thumbCtx = thumbCanvas.getContext('2d');
let thumbQueue = Promise.resolve();

// Миниатюры делаются по одной, в очереди: распаковывать сотни
// полноразмерных кадров разом - тот же удар по памяти.
function thumbnailFor(frame) {
    if (thumbCache.has(frame)) return Promise.resolve(thumbCache.get(frame));
    thumbQueue = thumbQueue.then(async () => {
        if (thumbCache.has(frame)) return;
        const img = new Image();
        await new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;  // битый кадр не должен вешать очередь
            img.src = frame;
        });
        if (!img.naturalWidth) return;
        thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
        thumbCtx.drawImage(img, 0, 0, THUMB_W, THUMB_H);
        thumbCache.set(frame, thumbCanvas.toDataURL());
    });
    return thumbQueue.then(() => thumbCache.get(frame));
}

function setThumb(img, frame) {
    img._frame = frame;  // к моменту готовности кадр в этом <img> мог смениться
    const cached = thumbCache.get(frame);
    if (cached) {
        img.src = cached;
        return;
    }
    img.removeAttribute('src');
    thumbnailFor(frame).then(thumb => {
        if (thumb && img._frame === frame) img.src = thumb;
    });
}

// Убрать из кэша миниатюры кадров, которых больше нет (каждый штрих
// создаёт новый кадр - без чистки кэш держал бы все старые версии)
function pruneThumbCache() {
    const alive = new Set(frames);
    for (const frame of thumbCache.keys()) {
        if (!alive.has(frame)) thumbCache.delete(frame);
    }
}

// Обновление миниатюры текущего кадра
function updateCurrentThumbnail() {
    const thumb = document.querySelector(`.frame-thumb[data-index="${currentFrameIndex}"]`);
    if (thumb) {
        setThumb(thumb, frames[currentFrameIndex]);
        thumb.style.background = currentBg();
    }
}

// Полное обновление списка миниатюр
function updateFramesUI() {
    pruneThumbCache();
    framesStrip.innerHTML = '';
    frames.forEach((frame, index) => {
        // Создаём контейнер для миниатюры и номера
        let container = document.createElement('div');
        container.style.position = 'relative';
        container.style.display = 'inline-block';
        container.style.margin = '2px';

        // Миниатюра
        let img = document.createElement('img');
        setThumb(img, frame);
        img.className = 'frame-thumb';
        img.style.background = frameBgs[index];
        img.dataset.index = index;
        if (index === currentFrameIndex) img.classList.add('current');

        // Номер кадра
        let number = document.createElement('span');
        number.textContent = index; // нумерация с 0
        number.style.position = 'absolute';
        number.style.top = '0';
        number.style.right = '0';
        number.style.backgroundColor = '#ff0000'; // красный
        number.style.color = 'white';
        number.style.fontSize = '10px';
        number.style.padding = '2px 4px';
        number.style.borderRadius = '2px';
        number.style.fontWeight = 'bold';
        number.style.zIndex = '1';
        number.style.lineHeight = '1';
        number.style.minWidth = '16px';
        number.style.textAlign = 'center';

        container.appendChild(img);
        container.appendChild(number);

        // Обработчик клика на контейнер
        container.addEventListener('click', async () => {
            if (playing || fileBusy || saving || !initialized) return;
            if (currentFrameIndex !== index) {
                saveCurrentFrame();
                updateHistory(index);
                currentFrameIndex = index;
                await loadCurrentFrame();
                await drawOnionSkin();
                updateFramesUI();
            }
        });

        framesStrip.appendChild(container);
    });
}

// ========== Работа с историей ==========

// Обновление истории при выборе нового кадра
function updateHistory(newIndex) {
    const oldIndex = currentFrameIndex;
    if (oldIndex === newIndex || oldIndex === -1) return;

    history.unshift(oldIndex);
    // Убираем дубликаты
    history = history.filter((value, idx, self) => self.indexOf(value) === idx);
    // Ограничиваем длину 3
    if (history.length > 3) history = history.slice(0, 3);
}

// Коррекция истории после вставки кадра (все индексы >= startIdx увеличиваются на 1)
function adjustHistoryAfterInsert(startIdx) {
    history = history.map(idx => idx >= startIdx ? idx + 1 : idx);
}

// Коррекция истории после удаления кадра (индексы > deleteIdx уменьшаются на 1, равные удаляются)
function adjustHistoryAfterDelete(deleteIdx) {
    history = history.map(idx => {
        if (idx > deleteIdx) return idx - 1;
        if (idx === deleteIdx) return -1;
        return idx;
    }).filter(idx => idx !== -1);
}

// ========== Работа с фоновыми слоями (луковая шелуха) ==========

// Шелуха подкрашивается в зелёный: штрихи прошлых кадров смешиваются с
// ONION_TINT (ONION_TINT_STRENGTH - доля зелёного). Так шелуху легко
// отличить от текущего кадра, и она видна даже там, где чернила совпадают
// с фоном кадра (чёрное на чёрном, белое на белом).
const ONION_TINT = document.documentElement.dataset.siteTheme === 'scary' ? '#7fff00' : '#81d9ff';
const ONION_TINT_STRENGTH = 0.6;
let onionCanvas = null;

function tintedOnionFrame(img) {
    if (!onionCanvas) {
        onionCanvas = document.createElement('canvas');
        onionCanvas.width = bgCanvas.width;
        onionCanvas.height = bgCanvas.height;
    }
    const ctx = onionCanvas.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1.0;
    ctx.clearRect(0, 0, onionCanvas.width, onionCanvas.height);
    ctx.drawImage(img, 0, 0, onionCanvas.width, onionCanvas.height);
    // source-atop: зелёный ложится только на уже нарисованные штрихи
    ctx.globalCompositeOperation = 'source-atop';
    ctx.globalAlpha = ONION_TINT_STRENGTH;
    ctx.fillStyle = ONION_TINT;
    ctx.fillRect(0, 0, onionCanvas.width, onionCanvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1.0;
    return onionCanvas;
}

async function drawOnionSkin() {
    // вызывается после любой смены текущего кадра - заодно показываем его фон
    applyBackground();
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.fillStyle = currentBg();
    bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);

    // Рисуем кадры из истории с нужной прозрачностью
    for (let i = 0; i < history.length; i++) {
        const idx = history[i];
        if (idx < 0 || idx >= frames.length) continue;
        const img = await loadImage(frames[idx]);
        if (i === 0) bgCtx.globalAlpha = 0.5;      // слой 0 (50%)
        else if (i === 1) bgCtx.globalAlpha = 0.25; // слой -1 (25%)
        else if (i === 2) bgCtx.globalAlpha = 0.125; // слой -2 (12.5%)
        bgCtx.drawImage(tintedOnionFrame(img), 0, 0, bgCanvas.width, bgCanvas.height);
    }
    bgCtx.globalAlpha = 1.0;
}

// ========== Загрузка текущего кадра в drawCanvas ==========

let frameLoadGeneration=0;
async function loadCurrentFrame() {
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    const generation=++frameLoadGeneration;
    const src=frames[currentFrameIndex];
    const img = await loadImage(src);
    if(generation!==frameLoadGeneration || frames[currentFrameIndex]!==src) return;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
}

// ========== Инициализация ==========

async function initFrames() {
    undoStack = [];
    history = [];
    // кисть по умолчанию - чернила первого кадра (в шаблоне уже выбраны)
    currentColor = inkBtn.dataset.color;
    if (typeof framesData !== 'undefined' && framesData.length > 0) {
        frames = framesData.slice();
        const first=await loadImage(frames[0]);
        if(first.naturalWidth!==drawCanvas.width || first.naturalHeight!==drawCanvas.height) {
            // Imported cartoons have uniform frame sizes. Legacy mixed-size
            // projects continue to use the original editor canvas.
            let uniform=true;
            for(const src of frames) {
                const image=await loadImage(src);
                if(image.naturalWidth!==first.naturalWidth || image.naturalHeight!==first.naturalHeight) { uniform=false; break; }
            }
            if(uniform) resizeCanvases(first.naturalWidth,first.naturalHeight);
        }
        frameBgs = readFrameBackgrounds(frames.length, WHITE);
        currentFrameIndex = 0;
        await loadCurrentFrame();
        await drawOnionSkin();
        updateFramesUI();
    } else {
        // Создаём первый пустой кадр (прозрачный)
        drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
        frames.push(drawCanvas.toDataURL());
        frameBgs = readFrameBackgrounds(1, BLACK);
        currentFrameIndex = 0;
        await drawOnionSkin();  // пока нет предыдущих, просто фон
        updateFramesUI();
    }
    pushState();
    updateSizeButtons();
    updateToolUI()
}

// ========== Рисование (только на drawCanvas) ==========

function getCanvasCoords(e) {
    const rect = drawCanvas.getBoundingClientRect();
    const scaleX = drawCanvas.width / rect.width;
    const scaleY = drawCanvas.height / rect.height;
    const mouseX = (e.clientX - rect.left) * scaleX;
    const mouseY = (e.clientY - rect.top) * scaleY;
    return { x: mouseX, y: mouseY };
}

function startDrawing(e) {
    if (fileBusy || !initialized || saving || playing) return;
    drawing = true;
    pushState()
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    const coords = getCanvasCoords(e);
    if (currentTool === 'eraser') {
        drawCtx.globalCompositeOperation = 'destination-out';
    } else {
        drawCtx.globalCompositeOperation = 'source-over';
        drawCtx.strokeStyle = currentColor;
    }
    drawCtx.lineWidth = brushSize;
    drawCtx.lineCap = 'round';
    drawCtx.beginPath();
    drawCtx.moveTo(coords.x, coords.y);
}

function draw(e) {
    if (!drawing) return;
    const coords = getCanvasCoords(e);
    drawCtx.lineTo(coords.x, coords.y);
    drawCtx.stroke();
    drawCtx.beginPath();
    drawCtx.moveTo(coords.x, coords.y);
}

function stopDrawing() {
    if (drawing) {
        drawing = false;
        drawCtx.closePath();
        drawCtx.globalCompositeOperation = 'source-over';
        saveCurrentFrame();
        updateCurrentThumbnail();
        if (lastMouseCoords) {
            drawCursor(lastMouseCoords.x, lastMouseCoords.y);
        }
    }
}

drawCanvas.addEventListener('mousedown', startDrawing);
drawCanvas.addEventListener('mousemove', (e) => {
    const coords = getCanvasCoords(e);
    lastMouseCoords = coords;
    if (drawing) {
        draw(e);
        // Во время рисования курсор не отображаем
        cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    } else {
        drawCursor(coords.x, coords.y);
    }
});
drawCanvas.addEventListener('mouseup', stopDrawing);
drawCanvas.addEventListener('mouseout', () => {
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    lastMouseCoords = null;
});

// ========== Управление кадрами ==========

addFrameBtn.addEventListener('click', async (e) => {
    if (playing || fileBusy || saving || !initialized) return;
    if (frames.length >= 5000) {
        alert('Достигнут лимит кадров (5000). Нельзя добавить новый кадр.');
        return;
    }
    pushState()
    saveCurrentFrame();
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    const emptyFrame = drawCanvas.toDataURL();
    const oldIdx = currentFrameIndex;
    const newBg = currentBg();  // новый кадр - на фоне текущего

    if (e.ctrlKey) {
        // Вставить перед текущим кадром (Ctrl)
        frames.splice(oldIdx, 0, emptyFrame);
        frameBgs.splice(oldIdx, 0, newBg);
        adjustHistoryAfterInsert(oldIdx); // сдвигаем индексы в истории
        // Добавляем старый кадр (теперь он на позиции oldIdx+1) в историю
        history.unshift(oldIdx + 1);
        // Убираем дубликаты и ограничиваем 3
        history = [...new Set(history)];
        if (history.length > 3) history = history.slice(0, 3);
        currentFrameIndex = oldIdx; // новый кадр становится текущим
    } else {
        // Вставить после текущего кадра
        frames.splice(oldIdx + 1, 0, emptyFrame);
        frameBgs.splice(oldIdx + 1, 0, newBg);
        adjustHistoryAfterInsert(oldIdx); // сдвигаем индексы в истории
        // Добавляем старый кадр (он остаётся на позиции oldIdx) в историю
        history.unshift(oldIdx);
        history = [...new Set(history)];
        if (history.length > 3) history = history.slice(0, 3);
        currentFrameIndex = oldIdx + 1; // переключаемся на новый кадр
    }

    await loadCurrentFrame();
    await drawOnionSkin();
    updateFramesUI();
});

deleteFrameBtn.addEventListener('click', async () => {
    if (playing || fileBusy || saving || !initialized) return;
    pushState()
    if (frames.length <= 1) {
        alert('Нельзя удалить единственный кадр');
        return;
    }
    saveCurrentFrame();
    const oldIdx = currentFrameIndex;
    frames.splice(oldIdx, 1);
    frameBgs.splice(oldIdx, 1);
    if (currentFrameIndex >= frames.length) {
        currentFrameIndex = frames.length - 1;
    }
    adjustHistoryAfterDelete(oldIdx);
    await loadCurrentFrame();
    await drawOnionSkin();
    updateFramesUI();
});

// ========== Предпросмотр ==========

async function drawPreviewFrame(index,generation) {
    const img = await loadImage(frames[index]);
    if (!playing || generation!==previewGeneration) return false;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
    // Скрываем шелуху, очистив bgCanvas и залив его фоном этого кадра
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.fillStyle = frameBgs[index];
    bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
    return true;
}

previewBtn.addEventListener('click', () => {
    if (playing) {
        stopPreview();
    } else {
        startPreview();
    }
});

function startPreview() {
    if (frames.length < 1 || fileBusy) return;
    fps = Number(document.getElementById('modal-fps').value) || 10;
    playing = true;
    previewBtn.innerHTML = '<i class="bi bi-pause-fill"></i>';
    previewBtn.title = 'Пауза';
    const generation=++previewGeneration;
    let pending=false;
    playInterval = setInterval(async () => {
        if(pending) return;
        pending=true;
        try {
            const next=(currentFrameIndex+1)%frames.length;
            if(await drawPreviewFrame(next,generation)) {
                currentFrameIndex=next; updateFramesUI();
            }
        } catch(error) { stopPreview(); alert(error.message); }
        finally {pending=false;}
    }, 1000 / fps);
}

function stopPreview() {
    playing = false;
    previewGeneration++;
    previewBtn.innerHTML = '<i class="bi bi-play-fill"></i>';
    previewBtn.title = 'Предпросмотр';
    clearInterval(playInterval);
    playInterval = null;
    // Возвращаем обычный режим: загружаем текущий кадр и шелуху
    loadCurrentFrame();
    drawOnionSkin();
}

// ========== Инструменты и цвета ==========

pencilTool.addEventListener('click', () => {
    currentTool = 'pencil';
    updateToolUI();
});

eraserTool.addEventListener('click', () => {
    currentTool = 'eraser';
    updateToolUI();
});

function updateToolUI() {
    // Убираем active у обеих кнопок
    pencilTool.classList.remove('active');
    eraserTool.classList.remove('active');
    // Добавляем active к выбранному инструменту
    if (currentTool === 'pencil') {
        pencilTool.classList.add('active');
    } else {
        eraserTool.classList.add('active');
    }
}

sizeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        sizeBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        brushSize = parseInt(btn.dataset.size);
    });
});

colorBtns.forEach(btn => {
    btn.addEventListener('click', () => selectColor(btn.dataset.color));
});

// Переключение фона текущего кадра чёрный <-> белый. Остальные кадры не
// меняются; чернила кадра перекрашиваются вместе с фоном (чёрное на белом
// становится белым на чёрном).
bgToggleBtn.addEventListener('click', async () => {
    if (playing) return;
    pushState();
    const oldBg = currentBg();
    recolorInk(contrastColor(oldBg), oldBg);
    frameBgs[currentFrameIndex] = contrastColor(oldBg);
    saveCurrentFrame();
    updateCurrentThumbnail();
    await drawOnionSkin();
});

// ========== Сохранение ==========

saveBtn.addEventListener('click', async () => {
    if (!initialized || fileBusy || saving) return;
    if (playing) { stopPreview(); await loadCurrentFrame(); }
    saveCurrentFrame();
    // прошлая ошибка сохранения не должна висеть при новой попытке
    if (!saving) {
        saveError.classList.add('d-none');
        saveProgress.classList.add('d-none');
    }
    saveModal.show();
});

confirmSave?.addEventListener('click', () => {
    if (fileBusy || !initialized) return;
    let title = document.getElementById('modal-title').value.trim();
    let fps = document.getElementById('modal-fps').value;
    let tags = readTags();
    let description = document.getElementById('modal-description').value.trim();
    let fpsNum = Number(fps);

    if (!title) {
        alert('Введите название');
        return;
    }

    // Проверка FPS
    if (!Number.isInteger(fpsNum) || fpsNum < 1 || fpsNum > 30) {
        alert('FPS должен быть целым числом от 1 до 30');
        return;
    }
    document.getElementById('title-input').value = title;
    document.getElementById('fps-input').value = fps;
    document.getElementById('tags-input').value = JSON.stringify(tags);
    document.getElementById('description-input').value = description;
    document.getElementById('frames-input').value = JSON.stringify(frames);
    frameBackgroundsInput.value = JSON.stringify(frameBgs);
    sendCartoon();
});

// ========== Отправка мульта на сервер ==========
// Фоновым запросом, без ухода со страницы: при любой ошибке (проверка
// кадров, лимит частоты, таймаут хостинга, обрыв связи) нарисованное
// остаётся в редакторе, а в окне сохранения - понятное сообщение.
// XMLHttpRequest, а не fetch - ради процента загрузки длинного мульта.
const saveProgress = document.getElementById('save-progress');
const saveError = document.getElementById('save-error');
let saving = false;

function getCsrfToken() {
    for (const c of document.cookie.split(';')) {
        const t = c.trim();
        if (t.startsWith('csrftoken=')) return decodeURIComponent(t.slice('csrftoken='.length));
    }
    return '';
}

function setSaveProgress(text) {
    saveProgress.textContent = text;
    saveProgress.classList.remove('d-none');
}

function failSave(text) {
    saving = false;
    if (confirmSave) confirmSave.disabled = false;
    saveProgress.classList.add('d-none');
    saveError.textContent = text;
    saveError.classList.remove('d-none');
}

// Ошибки, на которые сервер не ответил своим JSON (их отдаёт хостинг
// или Django до нашего кода)
function saveErrorForStatus(status) {
    if (status === 413) {
        return 'Мульт слишком большой для сервера. Попробуйте уменьшить число кадров.';
    }
    if (status === 502 || status === 503 || status === 504) {
        return 'Сервер не успел ответить. Возможно, мульт всё же сохранился - ' +
            'загляните в свой профиль в новой вкладке, прежде чем отправлять ещё раз. ' +
            'Эту вкладку с рисунком не закрывайте.';
    }
    if (status === 403) {
        return 'Сервер отклонил сохранение (403). Войдите в аккаунт в новой вкладке ' +
            'и попробуйте ещё раз - эту вкладку с рисунком не закрывайте.';
    }
    return 'Не удалось сохранить мульт (ошибка ' + status + '). Попробуйте ещё раз - рисунок никуда не делся.';
}

function sendCartoon() {
    if (saving || fileBusy || !editorForm) return;
    saving = true;
    confirmSave.disabled = true;
    saveError.classList.add('d-none');

    const data = new FormData(document.getElementById('editor-form'));
    // токен из формы мог устареть (вход/выход в другой вкладке) - берём
    // актуальный из cookie и шлём заголовком
    data.delete('csrfmiddlewaretoken');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', window.location.pathname + window.location.search);
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    xhr.setRequestHeader('X-CSRFToken', getCsrfToken());
    xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
            setSaveProgress('Отправка: ' + Math.round(e.loaded / e.total * 100) + '%');
        }
    };
    xhr.upload.onload = () => setSaveProgress('Сервер обрабатывает мульт…');
    xhr.onload = () => {
        let body = null;
        try { body = JSON.parse(xhr.responseText); } catch (e) { /* не JSON */ }
        if (xhr.status === 200 && body && body.redirect_url) {
            formChanged = false;  // сохранено - уходим без предупреждения
            setSaveProgress('Сохранено!');
            window.location.href = body.redirect_url;
            return;
        }
        failSave(body && body.error ? body.error : saveErrorForStatus(xhr.status));
    };
    xhr.onerror = () => failSave(
        'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз - рисунок никуда не делся.');
    setSaveProgress('Отправка: 0%');
    xhr.send(data);
}

// ========== Отмена действия ==========

let undoStack = [];
const MAX_UNDO = 20; // ограничим глубину

function pushState() {
    // Сохраняем копии frames и их фонов (массивы строк)
    const state = { frames: frames.slice(), bgs: frameBgs.slice() };
    undoStack.push(state);
    if (undoStack.length > MAX_UNDO) {
        undoStack.shift();
    }
}

// ========== Полноэкранный режим ==========

let isFullscreen = false;

function enterFullscreen() {
    isFullscreen = true;
    document.body.classList.add('editor-fullscreen');
    if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
    }
}

function exitFullscreen() {
    isFullscreen = false;
    document.body.classList.remove('editor-fullscreen');
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
    }
}

function toggleFullscreen() {
    if (isFullscreen) exitFullscreen(); else enterFullscreen();
}

document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && isFullscreen) {
        isFullscreen = false;
        document.body.classList.remove('editor-fullscreen');
    }
});

document.addEventListener('keydown', (e) => {
    if (fileBusy || !initialized || saving || playing) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    // Клавиша F (полноэкранный режим)
    if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        toggleFullscreen();
    }

    // Клавиша Z (отмена)
    if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        undo();
    }

    // Клавиша C (копировать)
    if (e.code === 'KeyC' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        copyFrame();
    }

    // Клавиша V (вставить)
    if (e.code === 'KeyV' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        pasteFrame();
    }

    // Клавиша B (карандаш)
    if (e.code === 'KeyB' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (currentTool !== 'pencil') {
            currentTool = 'pencil';
            updateToolUI();
        }
    }

    // Клавиша E (ластик)
    if (e.code === 'KeyE' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (currentTool !== 'eraser') {
            currentTool = 'eraser';
            updateToolUI();
        }
    }

    // Клавиша = (увеличить размер)
    if (e.code === 'Equal' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        changeBrushSize(1);
    }

    // Клавиша - (уменьшить размер)
    if (e.code === 'Minus' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        changeBrushSize(-1);
    }
});

function undo() {
    if (undoStack.length === 0) return;
    const state = undoStack.pop(); // восстанавливаем предыдущее состояние
    frames = state.frames.slice();
    frameBgs = state.bgs.slice();
    if (currentFrameIndex >= frames.length) currentFrameIndex = frames.length - 1;
    loadCurrentFrame().then(() => {
        drawOnionSkin();
        updateCurrentThumbnail();
        updateFramesUI(); // обновляем миниатюры и подсветку текущего кадра
    });
}

// ========== Добавление горячих клавиш C (копировать) и V (вставить) ==========

// Переменная для скопированного кадра
let copiedFrame = null;

function copyFrame() {
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    copiedFrame = { image: frames[currentFrameIndex], bg: currentBg() };
    // Можно добавить визуальный фидбек (например, всплывающее сообщение или изменение цвета кнопки)
    console.log('Кадр скопирован');
}

function pasteFrame() {
    if (copiedFrame === null) {
        alert('Сначала скопируйте кадр (клавиша C)');
        return;
    }
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    if (frames.length >= 5000) {
        alert('Достигнут лимит кадров (5000). Нельзя вставить кадр.');
        return;
    }

    // Сохраняем состояние для отмены
    pushState();

    // Заменяем текущий кадр скопированным (вместе с его фоном)
    frames[currentFrameIndex] = copiedFrame.image;
    frameBgs[currentFrameIndex] = copiedFrame.bg;

    // Перезагружаем интерфейс
    loadCurrentFrame().then(() => {
        drawOnionSkin();
        updateCurrentThumbnail();
    });
}

// ========== Добавление горячих клавиш + и - для изменения размера кисти ==========

// Функция обновления активности кнопок размера
function updateSizeButtons() {
    sizeBtns.forEach(btn => {
        const size = parseInt(btn.dataset.size);
        btn.classList.toggle('active', size === brushSize);
    });
}

// Функция изменения размера кисти
function changeBrushSize(direction) {
    let newSize;
    if (direction > 0) {
        newSize = Math.ceil(brushSize * 1.2);
    } else {
        newSize = Math.floor(brushSize * 0.8);
    }
    // Ограничения
    newSize = Math.min(500, Math.max(1, newSize));
    if (newSize === brushSize) return;
    brushSize = newSize;
    if (lastMouseCoords) {
        drawCursor(lastMouseCoords.x, lastMouseCoords.y);
    }
    updateSizeButtons();
}

// ========== Добавление предпросмотра размера кисти в виде круга под курсором ==========

let cursorCanvas = document.getElementById('cursor-canvas');
let cursorCtx = cursorCanvas.getContext('2d');
let lastMouseCoords = null; // последние координаты мыши для восстановления курсора

function drawCursor(x, y) {
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    if (x === undefined || y === undefined) return;

    const radius = brushSize / 2;

    if (brushSize <= 62) {
        cursorCtx.beginPath();
        cursorCtx.arc(x, y, radius, 0, 2 * Math.PI);
        cursorCtx.fillStyle = '#e0e0e0';
        cursorCtx.fill();
    } else {
        const strokeWidth = 4;
        cursorCtx.beginPath();
        cursorCtx.arc(x, y, radius - strokeWidth / 2, 0, 2 * Math.PI);
        cursorCtx.strokeStyle = '#e0e0e0';
        cursorCtx.lineWidth = strokeWidth;
        cursorCtx.stroke();
    }
}

// ========== Добавление предупреждения при уходе со страницы редактора ==========

// Предупреждение при уходе со страницы
let formChanged = false;

function markChanged() {
    formChanged = true;
}

// Отслеживаем изменения в редакторе
// Рисование (mousedown на canvas)
drawCanvas.addEventListener('mousedown', markChanged);

// Добавление/удаление кадров
addFrameBtn.addEventListener('click', markChanged);
deleteFrameBtn.addEventListener('click', markChanged);

// Предпросмотр
previewBtn.addEventListener('click', markChanged);

// При изменении инструментов, размера кисти, цвета – тоже помечаем (необязательно)
pencilTool.addEventListener('click', markChanged);
eraserTool.addEventListener('click', markChanged);
sizeBtns.forEach(btn => btn.addEventListener('click', markChanged));
colorBtns.forEach(btn => btn.addEventListener('click', markChanged));
bgToggleBtn.addEventListener('click', markChanged);

const originalSaveCurrentFrame = saveCurrentFrame;
saveCurrentFrame = function() {
    originalSaveCurrentFrame();
    markChanged();
};

// Однако осторожно: saveCurrentFrame вызывается и при сохранении мульта (перед отправкой), но там мы не хотим маркировать, потому что после сохранения предупреждение не нужно.
// Но это нормально, потому что при отправке формы мы сбросим флаг.

// Отключаем предупреждение при отправке формы
const editorForm = document.getElementById('editor-form');
editorForm?.addEventListener('submit', () => {
    formChanged = false;
});

// Также при клике на кнопку сохранения (открытие модального окна) не сбрасываем, но при успешном сохранении форма отправится и сбросит.
// При отмене модального окна предупреждение останется, что правильно.

// Предупреждение перед уходом
window.addEventListener('beforeunload', (e) => {
    if (formChanged) {
        e.preventDefault();
        e.returnValue = 'Вы уверены, что хотите выйти? Весь текущий прогресс будет удалён.';
        return e.returnValue;
    }
});

// ========== Локальный формат ==========
const fileInput = document.getElementById('cartoon-file');
const exportBtn = document.getElementById('export-file');
const importBtn = document.getElementById('import-file');
const fileStatus = document.getElementById('file-status');
const workspace = document.querySelector('.editor-left');
const field = id => document.getElementById(id);
let originalTags = [];
function readTags() {
    const value=field('modal-tags').value;
    return value===originalTags.join(', ') ? originalTags.slice() : value.split(',').map(s=>s.trim()).filter(Boolean);
}
function setMetadata(m) {
    originalTags=Array.isArray(m.tags) ? m.tags.filter(t=>typeof t==='string') : [];
    field('modal-title').value = m.title;
    field('modal-fps').value = m.fps;
    field('modal-tags').value = originalTags.join(', ');
    field('modal-description').value = m.description;
}
function metadata() {
    return {title:field('modal-title').value.trim(), description:field('modal-description').value.trim(),
        tags:readTags(),
        fps:Number(field('modal-fps').value), width:drawCanvas.width,height:drawCanvas.height,
        frame_backgrounds:frameBgs.slice()};
}
function busy(value, message='') {
    fileBusy = value;
    workspace.inert = value;
    if (exportBtn) exportBtn.disabled = value;
    if (confirmSave) confirmSave.disabled = value;
    if (fileStatus) fileStatus.textContent = message;
}
function resizeCanvases(width,height) {
    for (const canvas of [drawCanvas,bgCanvas,cursorCanvas]) {
        canvas.width=width; canvas.height=height;
    }
    onionCanvas=null;
}
async function normalizedFrames(width,height) {
    const canvas = document.createElement('canvas');
    canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d');
    const blobs=[];
    let size=0;
    for (const src of frames) {
        const img=await loadImage(src);
        let blob;
        if (img.naturalWidth===width && img.naturalHeight===height) blob=PpaaaaaFormat.fromDataURL(src);
        else {
            ctx.clearRect(0,0,width,height); ctx.drawImage(img,0,0,width,height);
            blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        }
        if (!blob || (size+=blob.size)>PpaaaaaFormat.LIMITS.total) throw new Error('Мульт слишком большой');
        blobs.push(blob);
    }
    return blobs;
}
importBtn?.addEventListener('click',()=>fileInput.click());
fileInput?.addEventListener('change',async()=>{
    const file=fileInput.files[0]; fileInput.value='';
    if(!file || fileBusy || saving || !initialized) return;
    if(playing) { stopPreview(); await loadCurrentFrame(); }
    const pixels=drawCtx.getImageData(0,0,drawCanvas.width,drawCanvas.height).data;
    const hasDrawing=frames.length>1 || typeof framesData!=='undefined' ||
        pixels.some((v,i)=>i%4===3 && v!==0);
    if(hasDrawing && !confirm('Заменить текущий мульт? Нарисованные кадры будут удалены.')) return;
    busy(true,'Проверка файла…');
    try {
        const {metadata:m,frames:blobs}=await PpaaaaaFormat.importFile(file);
        const next=[];
        for(const blob of blobs) next.push(await PpaaaaaFormat.toDataURL(blob));
        resizeCanvases(m.width,m.height);
        frames=next; frameBgs=m.frame_backgrounds.slice(); currentFrameIndex=0;
        history=[]; undoStack=[]; copiedFrame=null; thumbCache.clear();
        setMetadata(m);
        await loadCurrentFrame(); await drawOnionSkin(); updateFramesUI(); pushState();
        markChanged();
        busy(false,'Файл открыт');
    }catch(error){busy(false,'Ошибка: '+error.message); alert(error.message);}
});
exportBtn?.addEventListener('click',async()=>{
    if(fileBusy || saving || !initialized) return;
    busy(true,'Сохранение файла…');
    try {
        const m=metadata();
        const extension=field("file-extension").value;
        PpaaaaaFormat.validateMetadata({...m, format_version:PpaaaaaFormat.FORMAT,
            editor:{name:'Animate FX',version:PpaaaaaFormat.VERSION},frame_count:frames.length});
        const blobs=await normalizedFrames(m.width,m.height);
        const archive=await PpaaaaaFormat.exportFile(m,blobs);
        PpaaaaaFormat.download(archive,m.title,extension);
        saveModal.hide();
        if(!editorForm) formChanged=false;
        busy(false,'Файл сохранён');
    }catch(error){busy(false,'Ошибка: '+error.message); failSave(error.message);}
});
// Метаданные сохраняются при повторном открытии диалога.
setMetadata({title:typeof currentCartoonTitle==='undefined'?'':currentCartoonTitle,
    fps:typeof currentCartoonFps==='undefined'?10:currentCartoonFps,
    tags:typeof currentCartoonTags==='undefined'?[]:currentCartoonTags,
    description:typeof currentCartoonDescription==='undefined'?'':currentCartoonDescription});
workspace.inert=true;
initFrames().then(()=>{initialized=true;workspace.inert=false;}).catch(error=>alert(error.message));