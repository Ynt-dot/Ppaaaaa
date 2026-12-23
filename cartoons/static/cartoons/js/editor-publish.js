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

function publishCartoon(form, payload, encoding, progress) {
    return new Promise((resolve, reject) => {
        const fail = message => reject(new Error(message));
        const data = new FormData(form);
        data.delete("csrfmiddlewaretoken");
        if (encoding) data.set("encoding", encoding);
        data.set("frames_file", payload, "frames.bin");
        const xhr = new XMLHttpRequest();
        xhr.open("POST", location.pathname + location.search);
        xhr.setRequestHeader("X-Requested-With", "XMLHttpRequest");
        xhr.setRequestHeader("X-CSRFToken", getCsrfToken());
        xhr.responseType = "json";
        xhr.timeout = 180000;
        xhr.upload.onprogress = e => {
            if (e.lengthComputable) progress("Отправка " + Math.round(100 * e.loaded / e.total) + "%");
        };
        xhr.upload.onload = () => progress("Сайт проверяет мульт…");
        xhr.onerror = xhr.onabort = xhr.ontimeout = () => fail("Нет подтверждения от сайта. Проверьте соединение и публикацию.");
        xhr.onload = async () => {
            const result = xhr.response;
            if (xhr.status !== 200) return fail(result?.error || saveErrorForStatus(xhr.status));
            resolve(result);
        };
        xhr.send(data);
    });
}
