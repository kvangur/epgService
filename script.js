(() => {
  const FIXED_URL = 'https://circumvention-cors-easy.kvangur.workers.dev/?url=https://xmldata.epgservice.ru/EPGService/hs/xmldata/f91e4677-43da-4fb5-a3d4-f467f7aff51/index';
  const $ = id => document.getElementById(id);
  const listEl = $('list');
  const searchInput = $('search');
  const sortSelect = $('sort');
  const weekPicker = $('weekPicker');
  const summary = $('summary');
  const loaderBar = $('loaderBar');
  const statusLine = $('statusLine');
  const sentinel = $('sentinel');

  let channels = [], filtered = [], renderIndex = 0, observer = null;
  const PAGE = 150;

  function setStatus(t,p=0){statusLine.textContent=t;loaderBar.style.width=p+'%';}

  function parseXmlText(t){return new DOMParser().parseFromString(t,"application/xml");}

  // extract channels and store original href as origHref; dedupe by id
  function extractChannels(doc){
    const map = new Map();
    const nodes = [...doc.getElementsByTagName('channel')];
    nodes.forEach(n => {
      const id = n.getAttribute('id') || '';
      if (!id) return;
      if (map.has(id)) return; // dedupe
      const name = (n.querySelector('display-name[lang="ru"]') || n.querySelector('display-name'))?.textContent.trim() || '';
      const baseCh = n.querySelector('base-channel')?.textContent.trim() || '';
      const icon = n.querySelector('icon')?.getAttribute('src') || '';
      const href = n.querySelector('href')?.textContent.trim() || '';
      map.set(id, { id, name, baseCh, icon, origHref: href, href: href, rawNode: n.outerHTML, _epgOpen:false, _epgContainer:null });
    });
    return Array.from(map.values());
  }

  function normalizeToIsoDate(s){
    if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;
    const m=s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    if(m)return`${m[3]}-${m[2]}-${m[1]}`;
    const d=new Date(s);
    return isNaN(d)?null:d.toISOString().split('T')[0];
  }

  function getLastMonday(d){d=new Date(d);d.setDate(d.getDate()-((d.getDay()+6)%7));return d;}

  async function loadFromUrl(url){
    try{
      setStatus('Загрузка XML...',10);
      const t = await (await fetch(url)).text();
      const doc = parseXmlText(t);
      const weekEl = doc.querySelector('week');
      const iso = weekEl?normalizeToIsoDate(weekEl.textContent.trim()):null;
      weekPicker.value = iso||getLastMonday(new Date()).toISOString().split('T')[0];
      channels = extractChannels(doc);
      updateChannelHrefs();
      applyFilterAndSort();
      setupObserver();
      setStatus('Готово',100);
    }catch(err){
      setStatus('Ошибка загрузки: '+err.message,0);
      console.error(err);
    }
  }

  // use origHref to (re)build proxied href
  function updateChannelHrefs(){
    const selected = weekPicker.value;
    channels.forEach(c=>{
      if (c.origHref) {
        const base = c.origHref.split('?')[0];
        c.href = `https://circumvention-cors-easy.kvangur.workers.dev/?url=${base}?week=${selected}`;
      }
    });
  }

  function applyFilterAndSort(){
    const q = searchInput.value.trim().toLowerCase();
    filtered = channels.filter(c => !q || c.name.toLowerCase().includes(q) || c.baseCh.toLowerCase().includes(q));
    filtered.sort((a,b)=>sortSelect.value==='name_desc'?b.name.localeCompare(a.name,'ru'):a.name.localeCompare(b.name,'ru'));
    listEl.innerHTML='';
    summary.textContent=`Каналов: ${filtered.length}`;
    renderIndex=0;
    renderMore();
  }

  function createCard(c){
    const el = document.createElement('div');
    el.className = 'card';
    el.dataset.chanId = c.id;

    const icon = document.createElement('div');
    icon.className = 'icon';
    if(c.icon){
      const img = document.createElement('img');
      img.src = c.icon;
      img.loading = 'lazy';
      img.onerror = ()=>{ img.style.display='none'; icon.textContent='📺'; };
      icon.appendChild(img);
    } else icon.textContent='📺';

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = c.name||c.baseCh||c.id;
    const sub = document.createElement('div');
    sub.className = 'sub';
    const p1 = document.createElement('div');
    p1.className = 'pill';
    p1.textContent = `ID: ${c.id}`;
    sub.appendChild(p1);
    meta.appendChild(name);
    meta.appendChild(sub);

    const actions = document.createElement('div');
    actions.className = 'actions';
    // Program button:
    const btnProg = document.createElement('button');
    btnProg.textContent = 'Программа';
    btnProg.onclick = async () => {
      await toggleProgramForChannel(c, el, btnProg);
    };

    actions.append(btnProg);
    el.append(icon, meta, actions);

    return el;
  }

  function renderMore(){
    const end = Math.min(filtered.length, renderIndex + PAGE);
    const f = document.createDocumentFragment();
    for(let i=renderIndex;i<end;i++) f.append(createCard(filtered[i]));
    listEl.append(f);
    renderIndex=end;
  }

  function setupObserver(){
    if(observer) observer.disconnect();
    observer = new IntersectionObserver(e => { if(e[0].isIntersecting) renderMore(); }, {root:null, rootMargin:'200px'});
    observer.observe(sentinel);
  }

  /* ------------------ EPG embed logic (adapted from channel.html) ------------------ */

  function fmtTime(attr){
    if (!attr) return '';
    const s = attr.replace(/\s.*$/,'');
    if (s.length < 12) return s;
    const hh = s.slice(8,10), mm = s.slice(10,12);
    return `${hh}:${mm}`;
  }
  function escapeHtml(str){ return String(str).replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s])); }

  async function toggleProgramForChannel(channel, cardEl, toggleButton){
    // close if open
    if (channel._epgOpen) {
      const cont = channel._epgContainer;
      if (cont) {
        // disconnect observers stored on container
        try { if (cont._io) cont._io.disconnect(); } catch(e){}
        try { if (cont._cardObserver) cont._cardObserver.disconnect(); } catch(e){}
        cont.remove();
      }
      channel._epgContainer = null;
      channel._epgOpen = false;
      toggleButton.textContent = 'Программа';
      return;
    }

    // create container
    const container = document.createElement('div');
    container.className = 'epg-embed';
    container.innerHTML = `
      <div class="epg-topbar">
        <div style="display:flex;align-items:center;gap:10px;">
          <div class="epg-channel-head">
            <img class="epg-chlogo" alt="logo" style="display:none" />
            <div style="font-weight:700" class="epg-chname">Загрузка...</div>
          </div>
        </div>
        <div class="epg-controls">
          <div class="epg-dates" role="tablist" aria-label="Даты"></div>
          <button class="secondary epg-compact-toggle" title="Компактный вид">Компактный вид</button>
          <button class="secondary epg-today-btn" title="Перейти к сегодняшнему дню">Сегодня</button>
        </div>
      </div>
      <div class="epg-programmes"></div>
    `;
    // insert under card
    cardEl.after(container);
    channel._epgContainer = container;
    channel._epgOpen = true;
    toggleButton.textContent = 'Свернуть';

    const chLogoEl = container.querySelector('.epg-chlogo');
    const chNameEl = container.querySelector('.epg-chname');
    const datesBar = container.querySelector('.epg-dates');
    const programmesEl = container.querySelector('.epg-programmes');
    const compactToggle = container.querySelector('.epg-compact-toggle');
    const todayBtn = container.querySelector('.epg-today-btn');

    // show loading
    programmesEl.innerHTML = `<div class="epg-loading">Загрузка данных канала...</div>`;

    // if no href (origHref) — show message
    if (!channel.origHref) {
      programmesEl.innerHTML = `<div class="epg-empty">Ссылка на программу отсутствует</div>`;
      return;
    }

    // fetch XML
    try {
      const resp = await fetch(channel.href);
      if (!resp.ok) {
        const txt = await resp.text().catch(()=>'<no body>');
        programmesEl.innerHTML = `<div class="epg-empty">Ошибка HTTP ${resp.status} ${resp.statusText}<br><small>${escapeHtml(txt)}</small></div>`;
        return;
      }
      const xmlText = await resp.text();
      const doc = parseXmlText(xmlText);
      if (doc.querySelector && doc.querySelector('parsererror')) {
        programmesEl.innerHTML = `<div class="epg-empty">Ошибка парсинга XML</div>`;
        console.error('XML parse error', doc.querySelector('parsererror')?.textContent);
        return;
      }

      // header
      const chNode = doc.querySelector('channel');
      if (chNode) {
        const name = chNode.querySelector('display-name')?.textContent || chNode.getAttribute('id') || 'Канал';
        chNameEl.textContent = name;
        const iconSrc = chNode.querySelector('icon')?.getAttribute('src');
        if (iconSrc) { chLogoEl.src = iconSrc; chLogoEl.style.display = 'block'; chLogoEl.loading = 'lazy'; }
      }

      const progs = [...doc.getElementsByTagName('programme')];
      if (progs.length === 0) {
        programmesEl.innerHTML = `<div class="epg-empty">Нет программ</div>`;
        return;
      }

      const data = progs.map(p => {
        const start = p.getAttribute('start') || '';
        const stop = p.getAttribute('stop') || '';
        const title = p.querySelector('title')?.textContent || 'Без названия';
        const desc = p.querySelector('desc')?.textContent || '';
        const category = p.querySelector('category')?.textContent || '';
        const genre = p.querySelector('genre')?.textContent || '';
        const age = p.querySelector('rating')?.textContent || '';
        let date = (p.querySelector('date')?.textContent || '').trim();
        if (/^\d{8}$/.test(date)) date = `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}`;
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          const s = start.replace(/\s.*$/,'');
          if (/^\d{14}$/.test(s)) date = `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
        }
        return { start, stop, title, desc, category, genre, age, date };
      });

      const grouped = {};
      data.forEach(it => {
        const d = it.date || 'unknown';
        if (!grouped[d]) grouped[d] = [];
        grouped[d].push(it);
      });

      let dates = Object.keys(grouped).filter(d=>d!=='unknown').sort((a,b)=>a.localeCompare(b));
      if (dates.length === 0) {
        data.forEach(it => {
          const s = it.start.replace(/\s.*$/,'');
          if (s.length >= 8) {
            const d = `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
            it.date = d;
            if (!grouped[d]) grouped[d] = [];
            grouped[d].push(it);
          }
        });
        dates = Object.keys(grouped).filter(d=>d!=='unknown').sort((a,b)=>a.localeCompare(b));
      }

      if (dates.length === 0) {
        programmesEl.innerHTML = `<div class="epg-empty">Не удалось определить даты в документе</div>`;
        return;
      }

      // render date buttons (top)
      datesBar.innerHTML = '';
      dates.forEach(d => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'epg-dateItem';
        btn.dataset.date = d;
        const weekday = new Date(d).toLocaleDateString('ru-RU',{weekday:'short'});
        const daynum = new Date(d).getDate();
        btn.innerHTML = `<div style="font-size:13px">${weekday}</div><div style="font-weight:600">${daynum}</div>`;
        btn.onclick = (e) => {
  e.preventDefault();
  const target = container.querySelector(`[data-epg-day="${d}"]`);
  if (target) {
    // плавный скролл без фокуса
    target.parentElement.scrollTo({ top: target.offsetTop, behavior: 'smooth' });
    highlightDate(d);
  }
};

        datesBar.appendChild(btn);
      });

      // render programmes list
      programmesEl.innerHTML = '';
      const dayBlocks = {};
      dates.forEach(d => {
        const section = document.createElement('div');
        section.className = 'epg-daySection';
        section.dataset.epgDay = d;

        const sticky = document.createElement('div');
        sticky.className = 'epg-stickyDate';
        sticky.textContent = new Date(d).toLocaleDateString('ru-RU',{weekday:'long', day:'2-digit', month:'long'});
        section.appendChild(sticky);

        (grouped[d] || []).forEach((p, idx) => {
          const card = document.createElement('div');
          card.className = 'epg-program';
          let metaHtml = '';
          if(p.category) metaHtml += `<div>Категория: ${escapeHtml(p.category)}</div>`;
          if(p.genre) metaHtml += `<div>Жанр: ${escapeHtml(p.genre)}</div>`;
          if(p.age) metaHtml += `<div>Возраст: ${escapeHtml(p.age)}</div>`;
          card.innerHTML = `
            <div class="epg-time">${fmtTime(p.start)}</div>
            <div style="flex:1">
              <div class="epg-title">${escapeHtml(p.title)}</div>
              ${p.desc ? `<div class="epg-desc">${escapeHtml(p.desc)}</div>` : ''}
              ${metaHtml ? `<div class="epg-meta">${metaHtml}</div>` : ''}
            </div>
          `;
          section.appendChild(card);
          if (idx < (grouped[d] || []).length - 1) {
            const div = document.createElement('div');
            div.className = 'epg-divider';
            section.appendChild(div);
          }
        });

        programmesEl.appendChild(section);
        dayBlocks[d] = section;
      });

      function highlightDate(d){
        Array.from(datesBar.children).forEach(el => el.classList.toggle('active', el.dataset.date === d));
      }

      // today button
      const todayIso = new Date().toISOString().split('T')[0];
      todayBtn.onclick = () => {
        const nearest = dates.find(dd => dd >= todayIso) || dates[0];
        const target = container.querySelector(`[data-epg-day="${nearest}"]`);
        if (target) target.scrollIntoView({behavior:'smooth', block:'start'});
        highlightDate(nearest);
      };

      // observers: keep references on container for later disconnection
      const observerOptions = { root: programmesEl, rootMargin: '0px 0px -50% 0px', threshold: 0.01 };
      const io = new IntersectionObserver((entries) => {
        const visible = entries.filter(e => e.isIntersecting).sort((a,b)=>b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) {
          const d = visible.target.dataset.epgDay;
          if (d) highlightDate(d);
        }
      }, observerOptions);
      Object.values(dayBlocks).forEach(b => io.observe(b));
      container._io = io;

      // compact toggle
      let compact = false;
      const cardObserver = new IntersectionObserver((entries) => {
        entries.forEach(en => {
          if (en.isIntersecting) {
            en.target.classList.add('visible'); // optional, currently no anim classes used but harmless
          }
        });
      }, { root: programmesEl, threshold: 0.06 });
      programmesEl.querySelectorAll('.epg-program').forEach(card => cardObserver.observe(card));
      container._cardObserver = cardObserver;

      compactToggle.onclick = (e) => {
        e.preventDefault();
        compact = !compact;
        if (compact) {
          container.classList.add('epg-compact');
          compactToggle.textContent = 'Полный вид';
        } else {
          container.classList.remove('epg-compact');
          compactToggle.textContent = 'Компактный вид';
        }
      };

      // initial highlight and scroll
      highlightDate(dates[0]);
      const first = container.querySelector(`[data-epg-day="${dates[0]}"]`);
      if (first) first.scrollIntoView({behavior:'auto', block:'start'});

    } catch (err) {
      console.error('Fetch/parse error:', err);
      programmesEl.innerHTML = `<div class="epg-empty">Ошибка загрузки XML: ${escapeHtml(err.message || String(err))}</div>`;
    }
  }

  /* ------------------ UI events ------------------ */
  $('loadBtn').onclick = () => loadFromUrl(FIXED_URL);
  searchInput.oninput = applyFilterAndSort;
  sortSelect.onchange = applyFilterAndSort;

  weekPicker.oninput = e => {
    const val = e.target.value;
    if (!val) return;
    const d = new Date(val+'T00:00:00');
    if (d.getDay() !== 1){
      alert('Можно выбрать только понедельник');
      e.target.value = getLastMonday(new Date()).toISOString().split('T')[0];
      return;
    }
    updateChannelHrefs();
  };

  // initial state
  setStatus('Готов. Нажмите «Загрузить список каналов».');

})();
document.addEventListener('mousemove', e => {
  document.querySelectorAll('.channel-card, .program-item').forEach(el => {
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    el.style.setProperty('--x', `${x}px`);
    el.style.setProperty('--y', `${y}px`);
  });
});
