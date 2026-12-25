/*
 * API встраивания карты (добавлено для сервиса «Варды»).
 *
 * Страница матча открывает карту в iframe на том же домене и управляет ею
 * без перезагрузки:
 *
 *   window.dotaMap.isReady()                       — карта загружена и готова
 *   window.dotaMap.setWards([{ type, x, y, tip, team }])  — заменить все варды
 *        type: 'observer' | 'sentry', x/y — игровые юниты,
 *        team: 'radiant' | 'dire' — контурная обводка иконки цветом команды
 *   window.dotaMap.setHeroes([{ x, y, team, icon, name, highlight, dead, respawn }])
 *        team: 'radiant' | 'dire', icon — URL иконки героя,
 *        highlight — выделить (выбранный игрок),
 *        dead — герой мёртв (рисуется приглушённым), respawn — секунд до возрождения.
 *        Пустой массив — убрать героев.
 *
 *   tip — подсказка при наведении (или нажатии) на вард / героя:
 *        { title, team: 'radiant' | 'dire', lines: [строки] }. Вставляется как текст, не HTML.
 *
 *   Аналитика по многим матчам:
 *   window.dotaMap.setHeatmap([[x, y], ...], { weight })  — тепловая карта вардов
 *   window.dotaMap.setBuildings([{ x, y, team, kind, tip }])   — сооружения (квадраты)
 *        weight — вклад одной точки (0..1): чем больше вардов, тем меньше вклад
 *   window.dotaMap.setSpots([{ x, y, count, share, label, tip }])  — частые точки
 *        share — доля Observer (0..1): цвет кружка, label — номер в списке
 *   window.dotaMap.highlightSpot(index | null)  — выделить точку (наведение на список)
 *
 * Сообщения родительскому окну:
 *   { type: 'dota-map-ready' }               — карта загружена
 *   { type: 'dota-spot-click', index }       — клик по частой точке
 */
import SourceVector from 'ol/source/Vector';
import LayerVector from 'ol/layer/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import Style from 'ol/style/Style';
import Icon from 'ol/style/Icon';
import CircleStyle from 'ol/style/Circle';
import Fill from 'ol/style/Fill';
import Stroke from 'ol/style/Stroke';
import Text from 'ol/style/Text';
import Heatmap from 'ol/layer/Heatmap';
import RegularShape from 'ol/style/RegularShape';
import { worldToLatLon } from './conversion';
import mapConstants from './mapConstants';

const TEAM_COLORS = { radiant: '#79bb52', dire: '#dd5a43' };
const ICON_SIZE = 26;     // размер иконки героя на экране, px
const RING_RADIUS = 16;   // радиус обводки цвета команды, px
const DEAD_TEAM_COLORS = { radiant: 'rgba(121, 187, 82, 0.6)', dire: 'rgba(221, 90, 67, 0.6)' };

// ---------------------------------------------------------------------------
// Слой героев
// ---------------------------------------------------------------------------

class HeroLayer {
    constructor() {
        this.source = new SourceVector({});
        this.icons = {};     // url -> { img, size } после загрузки, null — пока грузится
        this.styleCache = {};
        this.layer = new LayerVector({
            title: 'Heroes',
            source: this.source,
            style: feature => this.style(feature),
            zIndex: 1000,     // поверх вардов и радиусов обзора
            updateWhileAnimating: true,
            updateWhileInteracting: true,
        });
    }

    // Картинку грузим сами: так известен её реальный размер и можно подобрать масштаб
    loadIcon(url) {
        if (!url || url in this.icons) return;
        this.icons[url] = null;
        const img = new Image();
        img.onload = () => {
            this.icons[url] = { img, size: [img.naturalWidth, img.naturalHeight] };
            this.styleCache = {};
            this.layer.changed();   // перерисовать героев уже с иконкой
        };
        img.onerror = () => { this.icons[url] = undefined; };
        img.src = url;
    }

    style(feature) {
        const team = feature.get('team');
        const url = feature.get('icon');
        const highlight = Boolean(feature.get('highlight'));
        const dead = Boolean(feature.get('dead'));
        const respawn = dead ? feature.get('respawn') : 0;
        const key = `${team}|${url}|${highlight}|${dead}|${respawn}`;
        if (this.styleCache[key]) return this.styleCache[key];

        // Живые герои рисуются поверх мёртвых
        const zIndex = dead ? 0 : (highlight ? 2 : 1);

        let stroke;
        if (highlight) stroke = new Stroke({ color: '#ffffff', width: 3 });
        else if (dead) stroke = new Stroke({ color: DEAD_TEAM_COLORS[team] || '#999999', width: 2, lineDash: [4, 3] });
        else stroke = new Stroke({ color: TEAM_COLORS[team] || '#cccccc', width: 3 });

        const styles = [new Style({
            zIndex,
            image: new CircleStyle({
                radius: highlight ? RING_RADIUS + 3 : RING_RADIUS,
                fill: new Fill({ color: dead ? 'rgba(22, 27, 32, 0.6)' : 'rgba(22, 27, 32, 0.85)' }),
                stroke,
            }),
        })];

        const icon = this.icons[url];
        if (icon) {
            const scale = ICON_SIZE / Math.max(icon.size[0], icon.size[1]);
            styles.push(new Style({
                zIndex,
                image: new Icon({
                    img: icon.img, imgSize: icon.size, scale, opacity: dead ? 0.35 : 1,
                }),
            }));
        }

        // Таймер возрождения под иконкой мёртвого героя
        if (dead && respawn > 0) {
            styles.push(new Style({
                zIndex,
                text: new Text({
                    text: String(respawn),
                    offsetY: RING_RADIUS + 10,
                    font: 'bold 12px sans-serif',
                    fill: new Fill({ color: '#ffffff' }),
                    stroke: new Stroke({ color: 'rgba(0, 0, 0, 0.85)', width: 3 }),
                }),
            }));
        }

        // Таймер меняет ключ каждую секунду — не даём кэшу стилей разрастаться
        if (Object.keys(this.styleCache).length > 500) this.styleCache = {};
        this.styleCache[key] = styles;
        return styles;
    }

    setHeroes(list) {
        this.source.clear(true);
        this.styleCache = Object.keys(this.styleCache).length > 500 ? {} : this.styleCache;
        const features = [];
        (list || []).forEach((h) => {
            const coordinate = worldToLatLon([h.x, h.y]);
            if (coordinate[0] < 0 || coordinate[0] > mapConstants.map_w
                || coordinate[1] < 0 || coordinate[1] > mapConstants.map_h) return;
            this.loadIcon(h.icon);
            const feature = new Feature(new Point(coordinate));
            feature.setProperties({
                team: h.team,
                icon: h.icon,
                name: h.name,
                highlight: h.highlight,
                dead: h.dead,
                respawn: h.respawn,
                tip: h.tip,
            }, true);
            features.push(feature);
        });
        this.source.addFeatures(features);
    }
}

// ---------------------------------------------------------------------------
// Аналитика по многим матчам: тепловая карта и частые точки
// ---------------------------------------------------------------------------

class HeatLayer {
    constructor() {
        this.source = new SourceVector({});
        // Если сборка не знает, где взять Heatmap (нет строки в rollup.config.js),
        // берём класс из подключённого OpenLayers (window.ol) — в полной сборке он есть
        const HeatmapLayer = (typeof Heatmap === 'function' && Heatmap)
            || (window.ol && window.ol.layer && window.ol.layer.Heatmap);
        if (!HeatmapLayer) throw new Error('ol/layer/Heatmap недоступен');
        this.layer = new HeatmapLayer({
            source: this.source,
            blur: 16,       // размытие, px
            radius: 8,      // радиус точки, px
            zIndex: 900,    // под частыми точками и героями
        });
    }

    setPoints(points, weight = 1) {
        this.source.clear(true);
        const features = (points || []).map(([x, y]) => {
            const f = new Feature(new Point(worldToLatLon([x, y])));
            f.set('weight', weight, true);
            return f;
        });
        this.source.addFeatures(features);
    }
}

const OBS_COLOR = '#e8c34a';
const SEN_COLOR = '#58aaee';

class SpotLayer {
    constructor() {
        this.source = new SourceVector({});
        this.highlighted = null;
        this.layer = new LayerVector({
            source: this.source,
            style: feature => this.style(feature),
            zIndex: 950,
        });
    }

    // Цвет — преобладающий тип вардов в точке, размер — сколько их там
    style(feature) {
        const share = feature.get('share');
        const color = share >= 0.65 ? OBS_COLOR : (share <= 0.35 ? SEN_COLOR : '#ffffff');
        const highlight = feature.get('index') === this.highlighted;
        return new Style({
            zIndex: highlight ? 2 : 1,
            image: new CircleStyle({
                radius: feature.get('radius') + (highlight ? 3 : 0),
                fill: new Fill({ color: highlight ? 'rgba(22, 27, 32, 0.75)' : 'rgba(22, 27, 32, 0.45)' }),
                stroke: new Stroke({ color, width: highlight ? 4 : 2.5 }),
            }),
            text: new Text({
                text: String(feature.get('label') || ''),
                font: 'bold 12px sans-serif',
                fill: new Fill({ color: '#ffffff' }),
                stroke: new Stroke({ color: 'rgba(0, 0, 0, 0.8)', width: 3 }),
            }),
        });
    }

    setSpots(spots) {
        this.source.clear(true);
        this.highlighted = null;
        const max = Math.max(1, ...(spots || []).map(s => s.count));
        const features = (spots || []).map((s, index) => {
            const f = new Feature(new Point(worldToLatLon([s.x, s.y])));
            f.setProperties({
                index,
                share: s.share,
                label: s.label,
                tip: s.tip,
                radius: 9 + 9 * Math.sqrt(s.count / max),   // площадь ~ числу вардов
            }, true);
            return f;
        });
        this.source.addFeatures(features);
    }

    highlight(index) {
        this.highlighted = index;
        this.layer.changed();
    }
}

// ---------------------------------------------------------------------------
// Подсказка у курсора: кто поставил вард, что с героем
// ---------------------------------------------------------------------------

const TIP_TEAM_COLORS = { radiant: '#8fd16a', dire: '#f07a62' };

// ---------------------------------------------------------------------------
// Сооружения: башни, казармы, трон — квадраты цвета команды.
// Квадрат есть — здание стоит; разрушенные страница просто не передаёт
// ---------------------------------------------------------------------------

const BUILDING_SIZE = { tower: 7, rax: 5, fort: 10 };   // половина диагонали квадрата, px

class BuildingLayer {
    constructor() {
        this.source = new SourceVector({});
        this.styleCache = {};
        this.layer = new LayerVector({
            title: 'Buildings',
            source: this.source,
            style: f => this.style(f.get('team'), f.get('kind')),
        });
    }

    style(team, kind) {
        const key = `${team}:${kind}`;
        if (!this.styleCache[key]) {
            this.styleCache[key] = new Style({
                image: new RegularShape({
                    points: 4,
                    radius: BUILDING_SIZE[kind] || 6,
                    angle: Math.PI / 4,          // ромб, повёрнутый на 45°, — квадрат
                    fill: new Fill({ color: TEAM_COLORS[team] || '#ccc' }),
                    stroke: new Stroke({ color: 'rgba(10, 12, 14, 0.9)', width: 1.5 }),
                }),
            });
        }
        return this.styleCache[key];
    }

    setBuildings(list) {
        this.source.clear(true);
        this.source.addFeatures((list || []).map((b) => {
            const f = new Feature(new Point(worldToLatLon([b.x, b.y])));
            f.setProperties({ team: b.team, kind: b.kind, tip: b.tip }, true);
            return f;
        }));
    }
}

class Tooltip {
    constructor(map, layers) {
        this.map = map;
        this.layers = layers;   // слои, у объектов которых есть свойство tip
        this.el = document.createElement('div');
        // Стили прямо здесь, чтобы не трогать scss карты
        Object.assign(this.el.style, {
            position: 'absolute',
            zIndex: 10,
            pointerEvents: 'none',
            display: 'none',
            maxWidth: '260px',
            padding: '7px 10px',
            background: 'rgba(22, 27, 32, 0.94)',
            border: '1px solid #36434f',
            borderRadius: '6px',
            color: '#e6eaee',
            font: '13px/1.4 system-ui, sans-serif',
            whiteSpace: 'normal',
        });
        map.getViewport().appendChild(this.el);

        map.on('pointermove', (evt) => {
            if (evt.dragging) return;
            this.showAt(evt.pixel);
        });
        // На сенсорных экранах наведения нет — показываем по нажатию
        map.on('singleclick', evt => this.showAt(evt.pixel));
        map.getViewport().addEventListener('mouseleave', () => this.hide());
    }

    featureAt(pixel) {
        return this.map.forEachFeatureAtPixel(
            pixel,
            f => (f.get('tip') ? f : undefined),
            { layerFilter: l => this.layers.includes(l), hitTolerance: 4 },
        );
    }

    showAt(pixel) {
        const feature = this.featureAt(pixel);
        const tip = feature && feature.get('tip');
        if (!tip) {
            this.hide();
            return;
        }
        this.render(tip);
        this.el.style.display = 'block';

        // Справа снизу от курсора; у края карты — с другой стороны
        const size = this.map.getSize();
        const w = this.el.offsetWidth;
        const h = this.el.offsetHeight;
        const left = pixel[0] + 16 + w > size[0] ? pixel[0] - 16 - w : pixel[0] + 16;
        const top = pixel[1] + 16 + h > size[1] ? pixel[1] - 16 - h : pixel[1] + 16;
        this.el.style.left = `${Math.max(4, left)}px`;
        this.el.style.top = `${Math.max(4, top)}px`;
    }

    render(tip) {
        this.el.textContent = '';
        const title = document.createElement('div');
        title.textContent = tip.title || '';
        title.style.fontWeight = '600';
        title.style.color = TIP_TEAM_COLORS[tip.team] || '#e6eaee';
        this.el.appendChild(title);
        (tip.lines || []).forEach((line) => {
            const row = document.createElement('div');
            row.textContent = line;
            row.style.color = '#b9c3cc';
            this.el.appendChild(row);
        });

        // Способности героя. Число поверх иконки — только фактический остаток перезарядки
        if (tip.abilities && tip.abilities.length) {
            const row = document.createElement('div');
            Object.assign(row.style, {
                display: 'flex', gap: '6px', flexWrap: 'wrap',
                marginTop: '6px', maxWidth: '250px',
            });
            tip.abilities.forEach((a) => {
                const cell = document.createElement('div');
                Object.assign(cell.style, {
                    position: 'relative', width: '30px', height: '30px', flex: '0 0 30px',
                });
                cell.title = a.remaining
                    ? `${a.name} — перезарядка: ${a.remaining} c` : (a.name || '');
                if (a.icon) {
                    const img = document.createElement('img');
                    img.src = a.icon;
                    img.width = 30;
                    img.height = 30;
                    Object.assign(img.style, { display: 'block', borderRadius: '3px' });
                    cell.appendChild(img);
                }
                if (a.remaining > 0) {
                    const overlay = document.createElement('div');
                    overlay.textContent = String(a.remaining);
                    Object.assign(overlay.style, {
                        position: 'absolute', inset: '0', display: 'grid', placeItems: 'center',
                        borderRadius: '3px', background: 'rgba(5, 8, 12, .68)',
                        color: '#ffffff', font: '600 14px/1 system-ui, sans-serif',
                        textShadow: '0 1px 2px #000',
                    });
                    cell.appendChild(overlay);
                }
                row.appendChild(cell);
            });
            this.el.appendChild(row);
        }
    }

    hide() {
        this.el.style.display = 'none';
    }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export default function createEmbedApi(interactiveMap) {
    const heroes = new HeroLayer();
    // Тепловая карта — необязательная часть: если модуль OpenLayers для неё недоступен
    // (например, сборка без строки 'ol/layer/Heatmap' в rollup.config.js),
    // карта должна работать дальше, просто без тепловой карты
    let heat = null;
    try {
        heat = new HeatLayer();
    }
    catch (e) {
        console.warn('[Варды] тепловая карта недоступна — проверьте rollup.config.js:', e);
    }
    const spots = new SpotLayer();
    const buildings = new BuildingLayer();
    let ready = false;
    let tooltip = null;

    return {
        heroLayer: heroes.layer,

        isReady() {
            return ready;
        },

        // Вызывается картой, когда слои загружены и варды из адреса расставлены
        markReady() {
            ready = true;
            const map = interactiveMap.map;
            // Сооружения — под вардами: вставляем слой перед слоем вардов
            const layers = map.getLayers();
            const wardIndex = layers.getArray().indexOf(interactiveMap.controls.ward.layer);
            if (wardIndex >= 0) layers.insertAt(wardIndex, buildings.layer);
            else map.addLayer(buildings.layer);
            if (heat) map.addLayer(heat.layer);
            map.addLayer(spots.layer);
            tooltip = new Tooltip(map, [interactiveMap.controls.ward.layer, heroes.layer,
                spots.layer, buildings.layer]);

            // Клик по частой точке — сообщаем странице, она раскроет точку в списке
            map.on('singleclick', (evt) => {
                const f = map.forEachFeatureAtPixel(evt.pixel, x => x,
                    { layerFilter: l => l === spots.layer, hitTolerance: 4 });
                if (f && window.parent !== window) {
                    window.parent.postMessage({ type: 'dota-spot-click', index: f.get('index') }, '*');
                }
            });
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'dota-map-ready' }, '*');
            }
        },

        setWards(list) {
            const ward = interactiveMap.controls.ward;
            try {
                interactiveMap.unhighlightWard();   // сбросить подсветку удаляемого варда
            }
            catch (e) { /* подсветки не было */ }
            ward.clearWards();
            if (tooltip) tooltip.hide();

            // addWard не возвращает созданный объект — ловим его через событие источника,
            // чтобы прикрепить подсказку
            let added = null;
            const onAdd = (e) => { added = e.feature; };
            ward.source.on('addfeature', onAdd);
            (list || []).forEach((w) => {
                added = null;
                // true — не переписывать адрес после каждого варда (сделаем один раз ниже)
                ward.addWard(worldToLatLon([w.x, w.y]), w.type, true, w.team);
                if (added && w.tip) added.set('tip', w.tip, true);
            });
            ward.source.un('addfeature', onAdd);
            ward.updateQueryString('observer');
            ward.updateQueryString('sentry');
        },

        // Есть ли поддержка тепловой карты в этой сборке
        hasHeatmap() {
            return Boolean(heat);
        },

        setHeatmap(points, options = {}) {
            if (!heat) return;
            heat.setPoints(points, options.weight === undefined ? 1 : options.weight);
        },

        setSpots(list) {
            spots.setSpots(list);
            if (tooltip) tooltip.hide();
        },

        highlightSpot(index) {
            spots.highlight(index === undefined ? null : index);
        },

        setBuildings(list) {
            buildings.setBuildings(list);
            if (tooltip) tooltip.hide();
        },

        setHeroes(list) {
            heroes.setHeroes(list);
            if (tooltip) tooltip.hide();
        },
    };
}
