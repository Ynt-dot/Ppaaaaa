// comments.js - блок комментариев: страница мульта и страницы конкурсов.
// Разметка - cartoons/_comments_block.html; страница подключает этот файл и
// вызывает initComments(config) со своими адресами (см. detail.html,
// contest.html). Код перенесён из detail.html без изменений логики.
window.initComments = function (config) {
    const COMMENTS_URL       = config.commentsUrl;
    const ADD_COMMENT_URL    = config.addCommentUrl;
    const SET_SORT_URL       = config.setSortUrl;
    const DEFAULT_AVATAR_URL = config.defaultAvatarUrl;
    const IS_AUTH            = config.isAuth;
    const MY_PROFILE_URL     = config.myProfileUrl || '';
    const LIKE_ICON       = config.likeIcon;
    // Текущий аватар пользователя: страница мульта может сменить его на лету
    // ("Установить аватар"), и новые комментарии должны показывать новый.
    const getMyAvatarSrc     = config.getMyAvatarSrc || (() => null);

    function getCsrf() {
        for (const c of document.cookie.split(';')) {
            const t = c.trim();
            if (t.startsWith('csrftoken=')) return decodeURIComponent(t.slice('csrftoken='.length));
        }
        return '';
    }
    function postJson(url, data) {
        return fetch(url, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', 'X-CSRFToken': getCsrf()},
            body: JSON.stringify(data),
        });
    }
    function escapeHtml(s) {
        const d = document.createElement('div');
        d.appendChild(document.createTextNode(s));
        return d.innerHTML;
    }
    function showLoginHint(beforeEl) {
        const parent = beforeEl.parentElement;
        if (parent.querySelector('.login-hint')) return;
        const hint = document.createElement('small');
        hint.className = 'login-hint text-muted me-2';
        hint.textContent = 'Войдите, чтобы ставить лайки';
        parent.insertBefore(hint, beforeEl);
        setTimeout(() => hint.remove(), 3000);
    }
    // ══════════════════════════════════════════════════════════════════════════
    // КОММЕНТАРИИ
    // ══════════════════════════════════════════════════════════════════════════
    const commentsList      = document.getElementById('comments-list');
    const loadMoreContainer = document.getElementById('load-more-container');
    const noCommentsMsg     = document.getElementById('no-comments-msg');
    const loadingSpinner    = document.getElementById('comments-loading');
    const loadMoreBtn       = document.getElementById('load-more-btn');

    let currentPage     = 1;
    let currentSort     = config.initialSort;
    let commentsLoading = false;

    // Рисованые полоски
    const REPLY_BAR_COLOR  = '#aaaaaa';
    const REPLY_BAR_ACTIVE = '#222222';

    function makeBarSvg(color) {
        return '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="20">' +
            '<path d="M7,0 C5.5,3 8.5,7 6.5,10 C5.5,13 8.5,17 7,20" ' +
            'stroke="' + color + '" stroke-width="2.5" fill="none" stroke-linecap="round"/>' +
            '</svg>';
    }
    function makeBarDataUrl(color) {
        // base64 надёжнее encodeURIComponent для SVG в background-image
        return 'url("data:image/svg+xml;base64,' + btoa(makeBarSvg(color)) + '")';
    }

    function repliesWord(n) {
        const m10 = n % 10, m100 = n % 100;
        if (m100 >= 11 && m100 <= 14) return 'ответов';
        if (m10 === 1) return 'ответ';
        if (m10 >= 2 && m10 <= 4) return 'ответа';
        return 'ответов';
    }
    function pluralReplies(n) {
        return n + ' ' + repliesWord(n);
    }
    // "2 (1) ответа" - (1) зелёным, число непрочитанных ответов на
    // всех уровнях вложенности; без скобок, если непрочитанных нет.
    function repliesLabelHTML(c) {
        const word = repliesWord(c.replies_count);
        if (c.new_replies_count > 0) {
            return c.replies_count +
                ' <span class="badge-slime">(' + c.new_replies_count + ')</span> ' +
                word;
        }
        return c.replies_count + ' ' + word;
    }

    function initCommentClamp(commentDiv) {
        const textEl    = commentDiv.querySelector('.comment-text-clamp');
        const toggleBtn = commentDiv.querySelector('.comment-expand-btn');
        if (!textEl || !toggleBtn) return;
        requestAnimationFrame(function() {
            if (textEl.scrollHeight > textEl.clientHeight + 2) toggleBtn.classList.remove('d-none');
        });
    }

    // maxRelLevel: максимальный относительный уровень для инлайн-показа;
    // при relLevel >= maxRelLevel кнопка ответов открывает модал
    function buildCommentEl(c, baseLevel, maxRelLevel) {
        if (baseLevel === undefined) baseLevel = 0;
        if (maxRelLevel === undefined) maxRelLevel = 9;
        const relLevel       = Math.max(0, c.level - baseLevel);
        const likeColorClass = c.user_liked ? 'text-danger' : 'text-secondary';
        const authorHTML     = c.is_deleted ? '' : (c.author_url
            ? '<a href="' + escapeHtml(c.author_url) + '" class="username-link">' + (c.author_badge ? '<span class="pumpkin-user">' + escapeHtml(c.author) + '</span>' : escapeHtml(c.author)) + '</a>'
            : escapeHtml(c.author));
        const avatarImgHTML  = '<img src="' + escapeHtml(c.avatar_url) + '" class="user-avatar-sm" alt="" data-author-url="' + escapeHtml(c.author_url || '') + '">';
        const avatarLink     = c.avatar_link_url ? '<a href="' + escapeHtml(c.avatar_link_url) + '">' + avatarImgHTML + '</a>' : avatarImgHTML;

        const editedMark  = (!c.is_deleted && c.is_edited) ? '<small class="text-muted edited-mark ms-1" style="font-size:0.72rem;">изм.</small>' : '';
        const pinnedBadge = '<i class="bi bi-pin-fill pin-badge ms-1" style="font-size:0.72rem;' + (c.is_pinned ? '' : 'display:none;') + '"></i>';
        const replyBtnHTML = IS_AUTH
            ? '<button class="reply-btn btn btn-link btn-sm p-0" style="font-size:0.72rem;" data-comment-id="' + c.id + '">Ответить</button>'
            : '';
        const dropdownHTML = (c.is_own || c.can_pin || c.can_delete || c.can_delete_own)
            ? '<div class="dropdown ms-2 flex-shrink-0">' +
              '<button class="btn btn-link btn-sm p-0 text-secondary" data-bs-toggle="dropdown" aria-expanded="false" style="font-size:1.1rem;line-height:1;text-decoration:none;">⋮</button>' +
              '<ul class="dropdown-menu dropdown-menu-end py-1">' +
              (c.is_own ? '<li><button class="dropdown-item edit-btn py-1" data-comment-id="' + c.id + '" style="font-size:0.88rem;">Редактировать</button></li>' : '') +
              (c.can_pin ? '<li><button class="dropdown-item pin-btn py-1" data-comment-id="' + c.id + '" style="font-size:0.88rem;">' + (c.is_pinned ? 'Открепить' : 'Закрепить') + '</button></li>' : '') +
              (c.can_delete_own ? '<li><button class="dropdown-item delete-own-comment-btn py-1 text-danger" data-comment-id="' + c.id + '" style="font-size:0.88rem;">Удалить</button></li>' : '') +
              (c.can_delete ? '<li><button class="dropdown-item delete-comment-btn py-1 text-danger" data-comment-id="' + c.id + '" style="font-size:0.88rem;">Удалить (админ)</button></li>' : '') +
              '</ul></div>'
            : '';
        const blockLabelHTML = c.show_block_label
            ? (c.is_blocked_author
                ? '<span class="comment-block-label text-body fw-bold flex-shrink-0" style="font-size:0.72rem;">пользователь заблокирован</span>'
                : '<button class="comment-block-label block-user-btn btn btn-link btn-sm p-0 text-secondary flex-shrink-0" data-comment-id="' + c.id + '" data-block-url="' + escapeHtml(c.block_url) + '" style="font-size:0.72rem;">заблокировать</button>')
            : '';
        const replyFormHTML = IS_AUTH
            ? '<div class="reply-form mt-2" data-form-id="' + c.id + '" style="display:none;">' +
              '<div class="d-flex gap-2">' +
              '<textarea class="form-control form-control-sm reply-textarea" rows="2" maxlength="2000" placeholder="Написать ответ..."></textarea>' +
              '<div class="d-flex flex-column gap-1">' +
              '<button class="btn btn-sm btn-github submit-reply-btn" data-comment-id="' + c.id + '" data-level="' + c.level + '">Отправить</button>' +
              '<button class="btn btn-sm btn-outline-secondary cancel-reply-btn" data-form-id="' + c.id + '">Отмена</button>' +
              '</div></div>' +
              '<div class="reply-error text-danger small mt-1" style="display:none;"></div>' +
              '</div>'
            : '';
        const editFormHTML = c.is_own
            ? '<div class="edit-form mt-2" data-edit-form-id="' + c.id + '" style="display:none;">' +
              '<div class="d-flex gap-2">' +
              '<textarea class="form-control form-control-sm edit-textarea" rows="2" maxlength="2000">' + escapeHtml(c.text) + '</textarea>' +
              '<div class="d-flex flex-column gap-1">' +
              '<button class="btn btn-sm btn-github submit-edit-btn" data-comment-id="' + c.id + '">Сохранить</button>' +
              '<button class="btn btn-sm btn-outline-secondary cancel-edit-btn" data-edit-form-id="' + c.id + '">Отмена</button>' +
              '</div></div>' +
              '<div class="edit-error text-danger small mt-1" style="display:none;"></div>' +
              '</div>'
            : '';

        let showRepliesHTML = '';
        if (c.replies_count > 0) {
            if (relLevel >= maxRelLevel) {
                // Слишком глубоко - открыть в модале
                showRepliesHTML = '<button class="view-thread-btn btn btn-link btn-sm p-0" data-comment-id="' + c.id + '" data-replies-count="' + c.replies_count + '" style="font-size:0.8rem;color:#888;text-decoration:none;">↳ ' + repliesLabelHTML(c) + ' →</button>';
            } else {
                showRepliesHTML = '<button class="show-replies-btn btn btn-link btn-sm p-0" data-comment-id="' + c.id + '" style="font-size:0.8rem;color:#888;text-decoration:none;">↳ ' + repliesLabelHTML(c) + '</button>';
            }
        }

        const commentDiv = document.createElement('div');
        commentDiv.className = 'comment-item';
        commentDiv.dataset.commentId = c.id;
        commentDiv.dataset.level = c.level;
        commentDiv.innerHTML =
            '<div class="comment-self' + (c.is_pinned ? ' pinned-comment' : '') + '">' +
            '<div class="d-flex gap-2 align-items-start">' +
            '<div class="flex-shrink-0">' + avatarLink + '</div>' +
            '<div class="flex-grow-1 min-w-0 c-body">' +
            '<div class="d-flex justify-content-between align-items-start">' +
            '<div><span class="fw-bold" style="font-size:0.9rem;">' + authorHTML + '</span>' +
            '<small class="text-muted ms-2 comment-date">' + escapeHtml(c.created_at) + '</small>' + editedMark + pinnedBadge + '</div>' +
            '<div class="d-flex align-items-center gap-2 flex-shrink-0">' + blockLabelHTML + dropdownHTML + '</div></div>' +
            '<div class="comment-text-wrap">' +
            '<p class="mb-0 desc-clamp comment-text-clamp" style="white-space:pre-wrap;margin-top:-3px;">' +
            (c.is_deleted ? '<em class="text-muted">Комментарий удалён</em>' : escapeHtml(c.text)) +
            '</p>' +
            '</div>' +
            '<div class="comment-expand-row">' +
            '<button class="comment-expand-btn btn btn-link btn-sm p-0 d-none" style="font-size:0.72rem;">развернуть</button>' +
            '</div>' + editFormHTML +
            '<div class="d-flex align-items-center gap-2 comment-meta-row">' +
            '<button class="btn btn-link btn-sm p-0 ' + likeColorClass + ' comment-like-btn" data-comment-id="' + c.id + '" style="font-size:0.72rem;">' + LIKE_ICON + ' <span class="comment-likes-count">' + c.likes_count + '</span></button>' +
            replyBtnHTML + '</div>' + replyFormHTML +
            '</div></div></div>' +
            '<div class="replies-container mt-1" data-parent-id="' + c.id + '"></div>' +
            (showRepliesHTML ? '<div class="mt-1 bottom-btns" data-for-id="' + c.id + '">' + showRepliesHTML + '</div>' : '');

        initCommentClamp(commentDiv);
        if (getMyAvatarSrc() && MY_PROFILE_URL)
            commentDiv.querySelectorAll('[data-author-url="' + MY_PROFILE_URL + '"]').forEach(function(img) { img.src = getMyAvatarSrc(); });

        // Полоска - единый элемент на весь replies-container этого комментария
        const childRelLevel = relLevel + 1;
        if (childRelLevel >= 1 && childRelLevel <= maxRelLevel) {
            const color = REPLY_BAR_COLOR;
            const repliesContainer = commentDiv.querySelector('.replies-container');
            repliesContainer.style.position = 'relative';
            repliesContainer.style.paddingLeft = '20px';
            const barEl = document.createElement('div');
            barEl.className = 'replies-bar';
            barEl.dataset.barLevel = childRelLevel;
            barEl.style.backgroundImage = makeBarDataUrl(color);
            repliesContainer.appendChild(barEl);
        }
        return commentDiv;
    }

    // ── Загрузка верхнеуровневых комментариев ─────────────────────────────
    async function loadComments(reset) {
        if (commentsLoading) return;
        commentsLoading = true;
        if (reset) {
            currentPage = 1;
            commentsList.innerHTML = '';
            loadMoreContainer.style.display = 'none';
            noCommentsMsg.style.display = 'none';
        }
        loadingSpinner.style.display = 'block';
        try {
            const resp = await fetch(COMMENTS_URL + '?page=' + currentPage + '&sort=' + currentSort);
            const data = await resp.json();
            data.comments.forEach(function(c) { commentsList.appendChild(buildCommentEl(c)); });
            loadMoreContainer.style.display = data.has_next ? 'block' : 'none';
            if (currentPage === 1 && data.total === 0) noCommentsMsg.style.display = 'block';
            currentPage++;
        } finally { loadingSpinner.style.display = 'none'; commentsLoading = false; }
    }

    loadMoreBtn.addEventListener('click', function() { loadComments(false); });

    // ── Показать ответы (первый клик) ──────────────────────────────────────
    async function handleShowReplies(showBtn, root) {
        const inModal     = (root === threadModalBody);
        const baseLevel   = inModal ? threadBaseLevel : 0;
        const maxRelLevel = 9;
        const commentId   = showBtn.dataset.commentId;
        showBtn.disabled  = true;
        showBtn.textContent = '...';
        try {
            const resp = await fetch('/comment/' + commentId + '/replies/?offset=0&per_page=10');
            const data = await resp.json();
            const container = root.querySelector('.replies-container[data-parent-id="' + commentId + '"]');
            if (container) data.comments.forEach(function(c) { container.appendChild(buildCommentEl(c, baseLevel, maxRelLevel)); });
            if (data.has_next) {
                showBtn.className = 'load-replies-btn btn btn-link btn-sm p-0';
                showBtn.style.cssText = 'font-size:0.8rem;color:#888;text-decoration:none;';
                showBtn.dataset.offset = 10;
                showBtn.dataset.per = 10;
                showBtn.textContent = '↳ ещё ответы';
                showBtn.disabled = false;
            } else {
                const bottomDiv = showBtn.closest('.bottom-btns');
                showBtn.remove();
                if (bottomDiv && !bottomDiv.children.length) bottomDiv.remove();
            }
        } catch {
            showBtn.disabled = false;
            showBtn.textContent = '↳ ошибка, попробуйте снова';
        }
    }

    // ── Загрузить ещё ответы ───────────────────────────────────────────────
    async function handleLoadReplies(loadBtn, root) {
        const inModal     = (root === threadModalBody);
        const baseLevel   = inModal ? threadBaseLevel : 0;
        const maxRelLevel = 9;
        const commentId   = loadBtn.dataset.commentId;
        const offset      = parseInt(loadBtn.dataset.offset) || 0;
        const per         = parseInt(loadBtn.dataset.per) || 10;
        loadBtn.disabled  = true;
        try {
            const resp = await fetch('/comment/' + commentId + '/replies/?offset=' + offset + '&per_page=' + per);
            const data = await resp.json();
            const container = root.querySelector('.replies-container[data-parent-id="' + commentId + '"]');
            if (container) data.comments.forEach(function(c) { container.appendChild(buildCommentEl(c, baseLevel, maxRelLevel)); });
            if (data.has_next) { loadBtn.dataset.offset = offset + per; loadBtn.disabled = false; }
            else {
                const bottomDiv = loadBtn.closest('.bottom-btns');
                loadBtn.remove();
                if (bottomDiv && !bottomDiv.children.length) bottomDiv.remove();
            }
        } catch { loadBtn.disabled = false; }
    }

    // ── Универсальный обработчик кликов по комментариям ───────────────────
    function handleCommentClick(e, root) {
        // Лайк
        const likeBtn = e.target.closest('.comment-like-btn');
        if (likeBtn) { handleCommentLike(likeBtn); return; }

        // Развернуть/свернуть текст
        const expandBtn = e.target.closest('.comment-expand-btn');
        if (expandBtn) {
            const cBody  = expandBtn.closest('.c-body');
            const textEl = cBody ? cBody.querySelector('.comment-text-clamp') : null;
            if (textEl) { const exp = textEl.classList.toggle('expanded'); expandBtn.textContent = exp ? 'свернуть' : 'развернуть'; }
            return;
        }

        // Кнопка «Ответить»
        const replyBtn = e.target.closest('.reply-btn');
        if (replyBtn) {
            const id   = replyBtn.dataset.commentId;
            const form = root.querySelector('.reply-form[data-form-id="' + id + '"]');
            if (form) {
                const visible = form.style.display !== 'none';
                form.style.display = visible ? 'none' : 'block';
                if (!visible) form.querySelector('textarea').focus();
            }
            return;
        }

        // Отмена ответа
        const cancelBtn = e.target.closest('.cancel-reply-btn');
        if (cancelBtn) {
            const form = root.querySelector('.reply-form[data-form-id="' + cancelBtn.dataset.formId + '"]');
            if (form) { form.style.display = 'none'; form.querySelector('textarea').value = ''; form.querySelector('.reply-error').style.display = 'none'; }
            return;
        }

        // Отправить ответ
        const submitReplyBtn = e.target.closest('.submit-reply-btn');
        if (submitReplyBtn) { handleSubmitReply(submitReplyBtn, root); return; }

        // Показать ответы (инлайн)
        const showRepliesBtn = e.target.closest('.show-replies-btn');
        if (showRepliesBtn) { handleShowReplies(showRepliesBtn, root); return; }

        // Загрузить ещё ответы
        const loadRepliesBtn = e.target.closest('.load-replies-btn');
        if (loadRepliesBtn) { handleLoadReplies(loadRepliesBtn, root); return; }

        // Посмотреть ветку (уровень >= 10 или из модала)
        const viewThreadBtn = e.target.closest('.view-thread-btn');
        if (viewThreadBtn) { openThreadModal(viewThreadBtn.dataset.commentId, root === threadModalBody); return; }

        // Редактировать
        const editBtn = e.target.closest('.edit-btn');
        if (editBtn) {
            const id        = editBtn.dataset.commentId;
            const commentEl = root.querySelector('.comment-item[data-comment-id="' + id + '"]');
            const editForm  = commentEl ? commentEl.querySelector('.edit-form[data-edit-form-id="' + id + '"]') : null;
            if (editForm) {
                const opening = editForm.style.display === 'none' || editForm.style.display === '';
                editForm.style.display = opening ? 'block' : 'none';
                if (commentEl) {
                    commentEl.querySelector('.comment-text-wrap').style.display = opening ? 'none' : '';
                    commentEl.querySelector('.comment-expand-row').style.display = opening ? 'none' : '';
                    commentEl.querySelector('.comment-meta-row').style.display  = opening ? 'none' : '';
                }
                if (opening) editForm.querySelector('.edit-textarea').focus();
            }
            return;
        }

        // Отмена редактирования
        const cancelEditBtn = e.target.closest('.cancel-edit-btn');
        if (cancelEditBtn) {
            const id       = cancelEditBtn.dataset.editFormId;
            const editForm = root.querySelector('.edit-form[data-edit-form-id="' + id + '"]');
            if (editForm) {
                editForm.style.display = 'none';
                editForm.querySelector('.edit-error').style.display = 'none';
                const commentEl = root.querySelector('.comment-item[data-comment-id="' + id + '"]');
                if (commentEl) {
                    const textEl = commentEl.querySelector('.comment-text-clamp');
                    editForm.querySelector('.edit-textarea').value = textEl ? textEl.textContent : '';
                    commentEl.querySelector('.comment-text-wrap').style.display = '';
                    commentEl.querySelector('.comment-expand-row').style.display = '';
                    commentEl.querySelector('.comment-meta-row').style.display  = '';
                }
            }
            return;
        }

        // Сохранить редактирование
        const submitEditBtn = e.target.closest('.submit-edit-btn');
        if (submitEditBtn) { handleSubmitEdit(submitEditBtn, root); return; }

        // Закрепить/открепить
        const pinBtn = e.target.closest('.pin-btn');
        if (pinBtn) { handlePinComment(pinBtn, root); return; }

        // Удалить (только администратор) - полное удаление вместе с ответами
        const deleteCommentBtn = e.target.closest('.delete-comment-btn');
        if (deleteCommentBtn) { handleDeleteComment(deleteCommentBtn, root); return; }

        // Удалить свой комментарий - ответы под ним остаются
        const deleteOwnCommentBtn = e.target.closest('.delete-own-comment-btn');
        if (deleteOwnCommentBtn) { handleDeleteOwnComment(deleteOwnCommentBtn, root); return; }

        // Заблокировать автора комментария
        const blockUserBtn = e.target.closest('.block-user-btn');
        if (blockUserBtn) { handleBlockUser(blockUserBtn, root); return; }
    }

    commentsList.addEventListener('click', function(e) { handleCommentClick(e, commentsList); });

    // При наведении на полоску - все полоски того же уровня темнеют
    function setupBarHoverHighlight(root) {
        root.addEventListener('mouseover', function(e) {
            const bar = e.target.closest('.replies-bar');
            if (!bar) return;
            const level = bar.dataset.barLevel;
            root.querySelectorAll('.replies-bar[data-bar-level="' + level + '"]').forEach(function(b) {
                b.style.backgroundImage = makeBarDataUrl(REPLY_BAR_ACTIVE);
            });
        });
        root.addEventListener('mouseout', function(e) {
            const bar = e.target.closest('.replies-bar');
            if (!bar) return;
            const level = bar.dataset.barLevel;
            root.querySelectorAll('.replies-bar[data-bar-level="' + level + '"]').forEach(function(b) {
                b.style.backgroundImage = makeBarDataUrl(REPLY_BAR_COLOR);
            });
        });
    }
    setupBarHoverHighlight(commentsList);

    async function handleCommentLike(btn) {
        if (btn.dataset.loading) return;
        btn.dataset.loading = '1';
        try {
            const resp = await postJson('/comment/' + btn.dataset.commentId + '/like/', {});
            if (resp.status === 401) { showLoginHint(btn); return; }
            if (resp.ok) {
                const d = await resp.json();
                btn.querySelector('.comment-likes-count').textContent = d.count;
                btn.classList.replace(d.liked ? 'text-secondary' : 'text-danger',
                                      d.liked ? 'text-danger' : 'text-secondary');
            }
        } finally { delete btn.dataset.loading; }
    }

    async function handleSubmitReply(submitBtn, root) {
        const inModal     = (root === threadModalBody);
        const baseLevel   = inModal ? threadBaseLevel : 0;
        const maxRelLevel = 9;
        const commentId   = submitBtn.dataset.commentId;
        const form        = root.querySelector('.reply-form[data-form-id="' + commentId + '"]');
        const textarea    = form.querySelector('textarea');
        const errorEl     = form.querySelector('.reply-error');
        const text        = textarea.value.trim();
        if (!text) { errorEl.textContent = 'Напишите что-нибудь!'; errorEl.style.display = 'block'; return; }
        errorEl.style.display = 'none';
        submitBtn.disabled = true;
        try {
            const resp = await postJson(ADD_COMMENT_URL, {text: text, parent_id: parseInt(commentId)});
            const d    = await resp.json();
            if (!resp.ok) { errorEl.textContent = d.error || 'Ошибка'; errorEl.style.display = 'block'; }
            else {
                form.style.display = 'none'; textarea.value = '';
                const newRelLevel = Math.max(0, d.level - baseLevel);
                if (newRelLevel > maxRelLevel) {
                    // Ответ глубже maxRelLevel - не показывать инлайн, обновить кнопку счётчика
                    const parentEl = root.querySelector('.comment-item[data-comment-id="' + commentId + '"]');
                    if (parentEl) {
                        let bottomDiv = parentEl.querySelector(':scope > .bottom-btns');
                        const existingBtn = bottomDiv ? bottomDiv.querySelector('.view-thread-btn') : null;
                        if (existingBtn) {
                            const newCount = (parseInt(existingBtn.dataset.repliesCount) || 0) + 1;
                            existingBtn.dataset.repliesCount = newCount;
                            existingBtn.textContent = '↳ ' + pluralReplies(newCount) + ' →';
                        } else {
                            if (!bottomDiv) {
                                bottomDiv = document.createElement('div');
                                bottomDiv.className = 'mt-1 bottom-btns';
                                bottomDiv.dataset.forId = commentId;
                                parentEl.appendChild(bottomDiv);
                            }
                            const btn = document.createElement('button');
                            btn.className = 'view-thread-btn btn btn-link btn-sm p-0';
                            btn.dataset.commentId = commentId;
                            btn.dataset.repliesCount = '1';
                            btn.style.cssText = 'font-size:0.8rem;color:#888;text-decoration:none;';
                            btn.textContent = '↳ ' + pluralReplies(1) + ' →';
                            bottomDiv.appendChild(btn);
                        }
                    }
                } else {
                    const container = root.querySelector('.replies-container[data-parent-id="' + commentId + '"]');
                    if (container) container.insertBefore(buildCommentEl(d, baseLevel, maxRelLevel), container.firstChild);
                }
            }
        } finally { submitBtn.disabled = false; }
    }

    async function handlePinComment(pinBtn, root) {
        if (pinBtn.dataset.loading) return;
        pinBtn.dataset.loading = '1';
        try {
            const commentId = pinBtn.dataset.commentId;
            const resp      = await postJson('/comment/' + commentId + '/pin/', {});
            if (resp.ok) {
                const d         = await resp.json();
                const commentEl = root.querySelector('.comment-item[data-comment-id="' + commentId + '"]');
                if (commentEl) {
                    const commentSelf = commentEl.querySelector('.comment-self');
                    if (commentSelf) commentSelf.classList.toggle('pinned-comment', d.pinned);
                    const badge = commentEl.querySelector('.pin-badge');
                    if (badge) badge.style.display = d.pinned ? '' : 'none';
                    pinBtn.textContent = d.pinned ? 'Открепить' : 'Закрепить';
                }
            }
        } finally { delete pinBtn.dataset.loading; }
    }

    function replaceWithBlockedLabel(blockBtn) {
        const label = document.createElement('span');
        label.className = 'comment-block-label text-body fw-bold flex-shrink-0';
        label.style.fontSize = '0.72rem';
        label.textContent = 'пользователь заблокирован';
        blockBtn.replaceWith(label);
    }

    async function handleBlockUser(blockBtn, root) {
        if (blockBtn.dataset.loading) return;
        blockBtn.dataset.loading = '1';
        try {
            const blockUrl = blockBtn.dataset.blockUrl;
            const resp = await postJson(blockUrl, {});
            if (!resp.ok) { alert('Не удалось заблокировать пользователя.'); return; }
            const d = await resp.json();
            if (!d.blocked) return;
            // Кнопка "заблокировать" под другими комментариями этого
            // же автора на этой странице (data-block-url одинаковый
            // для всех его комментариев) - меняем сразу все, а не
            // только ту, по которой кликнули.
            document.querySelectorAll(
                '.block-user-btn[data-block-url="' + CSS.escape(blockUrl) + '"]'
            ).forEach(replaceWithBlockedLabel);
        } finally { delete blockBtn.dataset.loading; }
    }

    async function handleDeleteComment(deleteBtn, root) {
        if (deleteBtn.dataset.loading) return;
        deleteBtn.dataset.loading = '1';
        try {
            const commentId = deleteBtn.dataset.commentId;

            let confirmMessage = 'Удалить этот комментарий?';
            try {
                const countResp = await fetch('/comment/' + commentId + '/descendants-count/');
                if (countResp.ok) {
                    const d = await countResp.json();
                    if (d.count > 0) {
                        confirmMessage = 'Удалить этот комментарий вместе с ' +
                            pluralReplies(d.count) + ' на него?';
                    }
                }
            } catch (e) { /* если не получилось узнать число ответов - покажем обычный вопрос */ }

            if (!confirm(confirmMessage)) return;

            const resp = await postJson('/comment/' + commentId + '/delete/', {});
            if (resp.ok) {
                const commentEl = root.querySelector('.comment-item[data-comment-id="' + commentId + '"]');
                if (commentEl) commentEl.remove();
            } else {
                alert('Не удалось удалить комментарий.');
            }
        } finally { delete deleteBtn.dataset.loading; }
    }

    // Удаление собственного комментария: сама запись не удаляется
    // (иначе пропали бы ответы под ней), поэтому вместо удаления
    // DOM-элемента просто подменяем его содержимое на плашку.
    async function handleDeleteOwnComment(deleteBtn, root) {
        if (deleteBtn.dataset.loading) return;
        if (!confirm('Удалить этот комментарий? Ответы на него останутся.')) return;
        deleteBtn.dataset.loading = '1';
        try {
            const commentId = deleteBtn.dataset.commentId;
            const resp = await postJson('/comment/' + commentId + '/delete-own/', {});
            if (resp.ok) {
                const commentEl = root.querySelector('.comment-item[data-comment-id="' + commentId + '"]');
                if (commentEl) applyDeletedCommentUI(commentEl);
            } else {
                const d = await resp.json().catch(function() { return {}; });
                alert(d.error || 'Не удалось удалить комментарий.');
            }
        } finally { delete deleteBtn.dataset.loading; }
    }

    function applyDeletedCommentUI(commentEl) {
        const cBody = commentEl.querySelector('.c-body');
        if (!cBody) return;

        const avatarImg = commentEl.querySelector('.user-avatar-sm');
        if (avatarImg) {
            avatarImg.src = DEFAULT_AVATAR_URL;
            avatarImg.removeAttribute('data-author-url');
            const avatarLink = avatarImg.closest('a');
            if (avatarLink) avatarLink.replaceWith(avatarImg);
        }

        const authorSpan = cBody.querySelector('.fw-bold');
        if (authorSpan) authorSpan.innerHTML = '';

        const editedMark = cBody.querySelector('.edited-mark');
        if (editedMark) editedMark.remove();

        const textEl = cBody.querySelector('.comment-text-clamp');
        if (textEl) {
            textEl.innerHTML = '<em class="text-muted">Комментарий удалён</em>';
            textEl.classList.remove('expanded');
        }
        const expandBtn = cBody.querySelector('.comment-expand-btn');
        if (expandBtn) expandBtn.classList.add('d-none');

        const editForm = cBody.querySelector('.edit-form');
        if (editForm) editForm.remove();

        const editBtn = cBody.querySelector('.edit-btn');
        if (editBtn && editBtn.closest('li')) editBtn.closest('li').remove();
        const deleteOwnBtn = cBody.querySelector('.delete-own-comment-btn');
        if (deleteOwnBtn && deleteOwnBtn.closest('li')) deleteOwnBtn.closest('li').remove();
    }

    async function handleSubmitEdit(submitBtn, root) {
        const commentId = submitBtn.dataset.commentId;
        const editForm  = root.querySelector('.edit-form[data-edit-form-id="' + commentId + '"]');
        const textarea  = editForm.querySelector('.edit-textarea');
        const errorEl   = editForm.querySelector('.edit-error');
        const text      = textarea.value.trim();
        if (!text) { errorEl.textContent = 'Напишите что-нибудь!'; errorEl.style.display = 'block'; return; }
        errorEl.style.display = 'none';
        submitBtn.disabled = true;
        try {
            const resp = await postJson('/comment/' + commentId + '/edit/', {text: text});
            const d    = await resp.json();
            if (!resp.ok) { errorEl.textContent = d.error || 'Ошибка'; errorEl.style.display = 'block'; }
            else {
                editForm.style.display = 'none';
                const commentEl = root.querySelector('.comment-item[data-comment-id="' + commentId + '"]');
                if (commentEl) {
                    const cBody  = commentEl.querySelector('.c-body');
                    const textEl = cBody.querySelector('.comment-text-clamp');
                    if (textEl) { textEl.textContent = d.text; textEl.classList.remove('expanded'); }
                    textarea.value = d.text;
                    cBody.querySelector('.comment-text-wrap').style.display = '';
                    cBody.querySelector('.comment-expand-row').style.display = '';
                    cBody.querySelector('.comment-meta-row').style.display  = '';
                    const dateEl = cBody.querySelector('.comment-date');
                    if (dateEl && !cBody.querySelector('.edited-mark')) {
                        const mark = document.createElement('small');
                        mark.className = 'text-muted edited-mark ms-1';
                        mark.style.fontSize = '0.72rem';
                        mark.textContent = 'изм.';
                        dateEl.insertAdjacentElement('afterend', mark);
                    }
                }
            }
        } finally { submitBtn.disabled = false; }
    }

    // ── Сортировка ────────────────────────────────────────────────────────
    document.querySelectorAll('.sort-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const sort = btn.dataset.sort;
            if (sort === currentSort) return;
            currentSort = sort;
            document.querySelectorAll('.sort-btn').forEach(function(b) { b.classList.remove('btn-dark'); b.classList.add('btn-outline-dark'); });
            btn.classList.replace('btn-outline-dark', 'btn-dark');
            postJson(SET_SORT_URL, {sort: sort});
            loadComments(true);
        });
    });

    // ── Отправка нового комментария ───────────────────────────────────────
    const submitCommentBtn = document.getElementById('submit-comment-btn');
    const commentText      = document.getElementById('comment-text');
    const commentError     = document.getElementById('comment-error');

    if (submitCommentBtn && commentText) {
        submitCommentBtn.addEventListener('click', async function() {
            const text = commentText.value.trim();
            if (!text) { commentError.textContent = 'Напишите что-нибудь!'; commentError.style.display = 'block'; return; }
            commentError.style.display = 'none';
            submitCommentBtn.disabled = true;
            try {
                const resp = await postJson(ADD_COMMENT_URL, {text: text});
                const d    = await resp.json();
                if (!resp.ok) { commentError.textContent = d.error || 'Ошибка'; commentError.style.display = 'block'; }
                else {
                    commentText.value = '';
                    noCommentsMsg.style.display = 'none';
                    if (currentSort === 'newest') commentsList.insertBefore(buildCommentEl(d), commentsList.firstChild);
                    else loadComments(true);
                }
            } finally { submitCommentBtn.disabled = false; }
        });
        commentText.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitCommentBtn.click(); }
        });
    }

    loadComments(true);

    // ── Enter в textarea ответов/редактирования ───────────────────────────
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Enter' || e.shiftKey) return;
        const ta = e.target;
        if (ta.classList.contains('reply-textarea')) {
            e.preventDefault();
            ta.closest('.reply-form').querySelector('.submit-reply-btn').click();
        } else if (ta.classList.contains('edit-textarea')) {
            e.preventDefault();
            ta.closest('.edit-form').querySelector('.submit-edit-btn').click();
        }
    });

    // ── Модал: ветка комментариев (уровень >= 10) ─────────────────────────
    const threadModalEl   = document.getElementById('threadModal');
    const threadModalBody = document.getElementById('thread-modal-body');
    const threadBackBtn   = document.getElementById('thread-back-btn');
    let threadRootId        = null;
    let threadModalInstance = null;
    let threadHistory       = [];
    let threadBaseLevel     = 0;

    threadModalBody.addEventListener('click', function(e) { handleCommentClick(e, threadModalBody); });
    setupBarHoverHighlight(threadModalBody);

    threadModalEl.addEventListener('hide.bs.modal', function() {
        if (document.activeElement && threadModalEl.contains(document.activeElement)) {
            document.activeElement.blur();
        }
    });

    threadModalEl.addEventListener('hidden.bs.modal', function() {
        threadHistory = [];
        threadBackBtn.classList.add('d-none');
        threadBaseLevel = 0;
    });

    threadBackBtn.addEventListener('click', function() {
        if (!threadHistory.length) return;
        const prev      = threadHistory.pop();
        threadRootId    = prev.rootId;
        threadBaseLevel = prev.baseLevel;
        threadModalBody.innerHTML = prev.bodyHTML;
        if (!threadHistory.length) threadBackBtn.classList.add('d-none');
    });

    async function openThreadModal(commentId, fromWithinModal) {
        if (fromWithinModal) {
            threadHistory.push({ rootId: threadRootId, baseLevel: threadBaseLevel, bodyHTML: threadModalBody.innerHTML });
            threadBackBtn.classList.remove('d-none');
        } else {
            threadHistory = [];
            threadBackBtn.classList.add('d-none');
        }
        threadRootId = commentId;
        threadModalBody.innerHTML = '<div class="text-center py-3"><div class="spinner-border spinner-border-sm text-secondary"></div></div>';
        if (!threadModalEl.classList.contains('show')) {
            if (!threadModalInstance) threadModalInstance = new bootstrap.Modal(threadModalEl);
            threadModalInstance.show();
        }
        await loadThread();
    }

    async function loadThread() {
        try {
            const resp = await fetch('/comment/' + threadRootId + '/thread/?page=1');
            const data = await resp.json();
            threadModalBody.innerHTML = '';
            threadBaseLevel = data.root.level;
            const rootEl = buildCommentEl(data.root, threadBaseLevel, 9);
            threadModalBody.appendChild(rootEl);
            // Автоматически разворачиваем первый уровень ответов
            const showBtn = rootEl.querySelector(':scope > .bottom-btns > .show-replies-btn');
            if (showBtn) handleShowReplies(showBtn, threadModalBody);
        } catch {
            threadModalBody.innerHTML = '<p class="text-muted text-center">Ошибка загрузки</p>';
        }
    }
};
