// Ppaaaaa publication adapter for Animate FX.
"use strict";

function getCsrfToken() {
    for (const c of document.cookie.split(';')) {
        const t = c.trim();
        if (t.startsWith('csrftoken=')) return decodeURIComponent(t.slice('csrftoken='.length));
    }
    return '';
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

function postPublication(url, data, progress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const fail = message => {
            const error = new Error(message);
            error.retryable = [0, 408, 500, 502, 503, 504].includes(xhr.status);
            reject(error);
        };
        xhr.open("POST", url);
        xhr.setRequestHeader("X-Requested-With", "XMLHttpRequest");
        xhr.setRequestHeader("X-CSRFToken", getCsrfToken());
        xhr.responseType = "json";
        xhr.timeout = 180000;
        xhr.upload.onprogress = e => {
            if (progress && e.lengthComputable) progress(Math.round(100 * e.loaded / e.total));
        };
        xhr.onerror = xhr.onabort = xhr.ontimeout = () =>
            fail("Нет подтверждения от сайта. Проверьте соединение и публикацию.");
        xhr.onload = () => {
            if (xhr.status !== 200) return fail(xhr.response?.error || saveErrorForStatus(xhr.status));
            resolve(xhr.response);
        };
        xhr.send(data);
    });
}

function publicationData(form) {
    const data = new FormData(form);
    data.delete("csrfmiddlewaretoken");
    return data;
}

window.frameTransport = {
    begin(form) {
        const data = new FormData();
        data.set("action", "begin");
        return postPublication(form.dataset.uploadUrl, data);
    },
    part(form, batch, index, png, progress) {
        const data = new FormData();
        data.set("batch", batch);
        data.set("part", index);
        data.set("png", png, "frame.png");
        return postPublication(form.dataset.uploadUrl, data, progress);
    },
    finish(form, batch, refs) {
        const data = publicationData(form);
        data.set("batch", batch);
        data.set("frame_plan", JSON.stringify(refs));
        data.set("revision", form.dataset.revision || "");
        return postPublication(location.pathname + location.search, data);
    }
};

// Older cached editors still send a single JSON file.
function publishCartoon(form, payload, encoding, progress) {
    const data = publicationData(form);
    if (encoding) data.set("encoding", encoding);
    data.set("frames_file", payload, "frames.bin");
    return postPublication(location.pathname + location.search, data,
        percent => progress("Отправка " + percent + "%"));
}
