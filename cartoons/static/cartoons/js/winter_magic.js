// Secret "snow": Santa crosses the page, outside text inputs.
(function () {
    const sequence = ['KeyS', 'KeyN', 'KeyO', 'KeyW'];
    let typed = [];
    let flying = false;
    document.addEventListener('keydown', function (e) {
        const target = e.composedPath()[0];
        if (document.documentElement.dataset.siteTheme === "scary" ||
            e.ctrlKey || e.metaKey || e.altKey || target.isContentEditable ||
            ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
            typed = [];
            return;
        }
        typed.push(e.code);
        typed = typed.slice(-sequence.length);
        if (typed.join() !== sequence.join() || flying) return;
        typed = [];
        flying = true;
        const santa = document.createElement('div');
        santa.className = 'winter-magic';
        santa.setAttribute('aria-hidden', 'true');
        santa.textContent = '🎅 🛷 🎁';
        const clean = () => { santa.remove(); flying = false; };
        santa.addEventListener('animationend', clean, { once: true });
        document.body.appendChild(santa);
    });
})();
