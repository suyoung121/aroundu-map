// ===== WASM 모듈 로드 =====
import Reco from "./reco.js?v=20251113";

// ===== DOM 요소 =====
const listEl       = document.getElementById("list");
const countEl      = document.getElementById("count");
const btnFind      = document.getElementById("btnFind");
const addrEl       = document.getElementById("myAddr");
const regionFilter = document.getElementById("regionFilter");
const chkOngoing   = document.getElementById("chkOngoing");

// ===== 키 설정 =====
const KAKAO_JS_KEY = "db7da9af0571b7182f5aecad53a084d4";
const SEOUL_KEY    = "4971614f7663686f38307a777a6849";

// ===== 공통 유틸 =====
function show(msg) {
  listEl.innerHTML = `<li class="muted">${msg}</li>`;
}
function append(msg) {
  listEl.innerHTML += `<li class="muted">${msg}</li>`;
}
function toStr(v, fallback = "") {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return fallback;
  return String(v);
}

// ===== 지역 라벨 (구 또는 도로명) =====
function getRegionLabel(place) {
  const p = toStr(place).trim();
  if (!p) return null;

  const gu = p.match(/([가-힣]+구)/);
  if (gu) return gu[1];

  const first = p.split(/[ ,]/)[0];
  if (first && first.length >= 2) return first;

  return null;
}

// ===== 거리 계산 =====
function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI/180;
  const dLng = (lng2 - lng1) * Math.PI/180;
  const a =
    Math.sin(dLat/2)**2 +
    Math.cos(lat1*Math.PI/180) *
    Math.cos(lat2*Math.PI/180) *
    Math.sin(dLng/2)**2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

// ===== 날짜 문자열 → "오늘 진행 중인지" 판단 =====
function isEventOngoing(ev, today = new Date()) {
  const raw = toStr(ev.date).trim();
  if (!raw) return true; // 날짜 없으면 일단 포함시킴 (필터에 안 잘리게)

  // "2025.11.22 ~ 2025.12.31" / "2025-11-22~2025-12-31" 형태 둘 다 대응
  const matches = [...raw.matchAll(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/g)];
  if (matches.length === 0) return true; // 파싱 실패하면 포함

  const toDate = (m) => {
    const y = Number(m[1]);
    const mth = Number(m[2]) - 1;
    const d = Number(m[3]);
    return new Date(y, mth, d);
  };

  const start = toDate(matches[0]);
  const end   = matches[1] ? toDate(matches[1]) : start;

  // 시각은 무시하고 날짜 기준으로 비교
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const s = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const e = new Date(end.getFullYear(),   end.getMonth(),   end.getDate());

  return t >= s && t <= e;
}

// ===== Kakao 지도 상태 =====
let map = null;
let geocoder = null;
let markers = [];
let myMarkerImage = null;
let eventMarkers = new Map();
let rippleOverlay = null;

// ===== 데이터 상태 =====
let allEventsWithLoc = [];
let centerCache = null;
let currentRegion = "all";

// ===== Kakao SDK 로딩 =====
async function loadKakao() {
  if (window.kakao && window.kakao.maps) return;

  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_JS_KEY}&autoload=false&libraries=services`;
    s.onload  = () => window.kakao.maps.load(resolve);
    s.onerror = () => reject(new Error("Kakao SDK 로드 실패"));
    document.head.appendChild(s);
  });
}

// ===== 지도 생성 =====
function createMap(center) {
  const container = document.getElementById("map");

  if (!myMarkerImage) {
    const imgSrc = "https://t1.daumcdn.net/localimg/localimages/07/mapapidoc/markerStar.png";
    myMarkerImage = new kakao.maps.MarkerImage(imgSrc, new kakao.maps.Size(24, 35));
  }

  map = new kakao.maps.Map(container, {
    center: new kakao.maps.LatLng(center.lat, center.lng),
    level: 6
  });

  geocoder = new kakao.maps.services.Geocoder();
}

function clearMarkers() {
  markers.forEach(m => m.setMap(null));
  markers = [];
  eventMarkers.clear();
}

function drawMarkers(center, items) {
  clearMarkers();
  const bounds = new kakao.maps.LatLngBounds();

  // 내 위치
  const myPos = new kakao.maps.LatLng(center.lat, center.lng);
  const myMarker = new kakao.maps.Marker({
    position: myPos,
    image: myMarkerImage
  });
  myMarker.setMap(map);
  markers.push(myMarker);
  bounds.extend(myPos);

  // 행사 마커
  items.forEach(item => {
    const ev = item.event;
    const pos = new kakao.maps.LatLng(ev.location.lat, ev.location.lng);
    const mk = new kakao.maps.Marker({ position: pos, title: ev.title });

    mk.setMap(map);
    markers.push(mk);
    bounds.extend(pos);

    eventMarkers.set(ev.id, mk);
  });

  map.setBounds(bounds);
}

// ===== 파동 효과 =====
function showRipple(position) {
  if (rippleOverlay) {
    rippleOverlay.setMap(null);
    rippleOverlay = null;
  }

  const div = document.createElement("div");
  div.className = "ping-circle";

  rippleOverlay = new kakao.maps.CustomOverlay({
    position,
    content: div,
    zIndex: 9999
  });

  rippleOverlay.setMap(map);

  setTimeout(() => {
    if (rippleOverlay) {
      rippleOverlay.setMap(null);
      rippleOverlay = null;
    }
  }, 1500);
}

// ===== 위치/주소 =====
function getCenter() {
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(
      pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      ()  => resolve({ lat: 37.5665, lng: 126.9780 }), // 실패 시 서울시청
      { enableHighAccuracy: true, timeout: 3000 }
    );
  });
}

function updateMyAddress(center) {
  geocoder.coord2Address(center.lng, center.lat, (result, status) => {
    if (status === kakao.maps.services.Status.OK && result.length) {
      addrEl.textContent = `🌐 현재 위치: ${
        result[0].road_address?.address_name ??
        result[0].address?.address_name
      }`;
    }
  });
}

// ===== 지오코딩 =====
function geocodePlace(name) {
  return new Promise(resolve => {
    geocoder.addressSearch(name, (result, status) => {
      if (status === kakao.maps.services.Status.OK && result.length) {
        resolve({
          lat: parseFloat(result[0].y),
          lng: parseFloat(result[0].x)
        });
      } else resolve(null);
    });
  });
}


// ===== 서울 API → CulturalEvent =====
function mapRowToCulturalEvent(j) {
  const place   = toStr(j.PLACE);
  const orgLink = toStr(j.ORG_LINK);    // 기관 홈페이지, 인스타 등
  const hmpg    = toStr(j.HMPG_ADDR);   // 문화포털 상세 URL

  // 1) HMPG_ADDR 우선, 없으면 ORG_LINK 사용
  let finalUrl = (hmpg || orgLink || "").trim();

  // 2) http/https 스킴 없으면 https:// 붙여서 보정
  if (finalUrl && !/^https?:\/\//i.test(finalUrl)) {
    finalUrl = "https://" + finalUrl;
  }

  return {
    // id는 예전처럼 ORG_LINK → TITLE → 랜덤 순서로 부여
    id:         toStr(j.ORG_LINK || j.TITLE || crypto.randomUUID()),
    title:      toStr(j.TITLE, "(제목 없음)"),
    place,
    date:       toStr(j.DATE),
    codeName:   toStr(j.CODENAME),
    themeCode:  toStr(j.THEMECODE),
    program:    toStr(j.PROGRAM),

    // 🔹 상세 패널의 “행사 페이지 열기”에서 바로 쓰는 URL
    url:        finalUrl,

    // 🔹 지역 선택 드롭다운에 쓰는 라벨 (동작구 / 연서로 등)
    regionLabel: getRegionLabel(place),

    // 좌표는 나중에 지오코딩으로 채움
    location: {
      lat: NaN,
      lng: NaN
    }
  };
}


// ===== 더미 데이터 (API 실패 시) =====
function dummyEvents() {
  const a = {
    id:  "dummy-1",
    url: "",
    title: "서울 겨울 빛 축제 2025",
    place: "서울광장 일대",
    date: "2025.11.22 ~ 2025.12.31",
    codeName: "축제",
    themeCode: "연말·야간축제",
    program: "야외 미디어 파사드, 푸드트럭, 버스킹 공연",
    regionLabel: getRegionLabel("서울광장"),
    location: { lat: 37.5665, lng: 126.9780 }
  };
  const b = {
    id:  "dummy-2",
    url: "",
    title: "연말 클래식 갈라 콘서트",
    place: "예술의전당 콘서트홀",
    date: "2025.12.20 ~ 2025.12.21",
    codeName: "클래식",
    themeCode: "연말공연",
    program: "오케스트라 갈라 프로그램",
    regionLabel: getRegionLabel("서초구 예술의전당"),
    location: { lat: 37.4809, lng: 127.0137 }
  };
  const c = {
    id:  "dummy-3",
    url: "",
    title: "서울 일러스트레이션 페어 F/W",
    place: "성수동 복합문화공간",
    date: "2025.11.29 ~ 2025.12.08",
    codeName: "전시",
    themeCode: "디자인·일러스트",
    program: "독립 일러스트레이터 굿즈·포스터 전시",
    regionLabel: getRegionLabel("성수동"),
    location: { lat: 37.5446, lng: 127.0565 }
  };
  return [a, b, c];
}

// ===== 서울 열린데이터 호출 (https 프록시 사용: Netlify에서도 동작용) =====
async function fetchSeoulEvents(apiKey = SEOUL_KEY, rows = 400) {
  try {
    if (!apiKey) {
      append("⚠️ 서울 API 키가 없어 더미데이터로 표시합니다.");
      return dummyEvents();
    }

    // 원래 서울 API 주소 (http라서 직접 호출하면 https 도메인에서 막힘)
    const baseUrl = `http://openapi.seoul.go.kr:8088/${apiKey}/json/culturalEventInfo/1/${rows}/`;

    // AllOrigins 프록시를 통해 https로 우회 호출
    const url = `https://api.allorigins.win/raw?url=${encodeURIComponent(baseUrl)}`;
    console.log("서울 API 프록시 URL:", url);

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`프록시/서울 API 오류: HTTP ${res.status}`);
    }

    const json = await res.json();
    console.log("서울 API 응답 예:", json);

    const rowsData = json?.culturalEventInfo?.row ?? [];
    if (!rowsData.length) {
      append("⚠️ 응답은 성공했지만 row가 비어 있습니다. 더미데이터로 대체합니다.");
      return dummyEvents();
    }

    return rowsData.map(mapRowToCulturalEvent);
  } catch (err) {
    console.error("서울 API 호출 중 에러:", err);
    append("⚠️ 서울 API 호출 실패 → 더미데이터로 표시합니다.");
    return dummyEvents();
  }
}

// ===== 내 위치 기준 구 이름 얻기 (동작구 같은 것) =====
function getCenterRegionLabel(center) {
  return new Promise(resolve => {
    if (!geocoder) {
      geocoder = new kakao.maps.services.Geocoder();
    }
    geocoder.coord2RegionCode(center.lng, center.lat, (result, status) => {
      if (status === kakao.maps.services.Status.OK && result.length > 0) {
        resolve(result[0].region_2depth_name || null); // 예: "동작구"
      } else {
        resolve(null);
      }
    });
  });
}

// ===== 오른쪽 상세 패널 =====
let detailPanel = null;
let detailTitleEl, detailMetaEl, detailProgramEl, detailDistanceEl;
let detailLinkEl, detailRouteEl, detailCloseEl;

function ensureDetailPanel() {
  if (detailPanel) return;

  detailPanel = document.createElement("div");
  detailPanel.style.position = "fixed";
  detailPanel.style.top = "0";
  detailPanel.style.right = "0";
  detailPanel.style.width = "320px";
  detailPanel.style.height = "100vh";
  detailPanel.style.background = "#ffffff";
  detailPanel.style.boxShadow = "0 0 18px rgba(15,23,42,0.25)";
  detailPanel.style.padding = "16px 18px";
  detailPanel.style.display = "flex";
  detailPanel.style.flexDirection = "column";
  detailPanel.style.gap = "8px";
  detailPanel.style.zIndex = "99999";
  detailPanel.style.transform = "translateX(100%)";
  detailPanel.style.transition = "transform 0.2s ease-out";

  detailPanel.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
      <h2 id="detailTitle" style="font-size:1rem; margin:0; flex:1 1 auto; padding-right:8px;"></h2>
      <button id="detailClose" style="border:none; background:transparent; cursor:pointer; font-size:1.1rem;">✕</button>
    </div>
    <div id="detailMeta" style="font-size:0.85rem; color:#4b5563; line-height:1.4;"></div>
    <div id="detailProgram" style="font-size:0.85rem; color:#374151; margin-top:6px;"></div>
    <div id="detailDistance" style="font-size:0.8rem; color:#6b7280; margin-top:4px;"></div>
    <div style="margin-top:auto; display:flex; flex-direction:column; gap:6px;">
      <a id="detailLink" href="#" target="_blank" rel="noopener noreferrer" style="
        text-align:center;
        text-decoration:none;
        padding:8px 10px;
        border-radius:999px;
        background:#2563eb;
        color:#fff;
        font-size:0.85rem;
        font-weight:600;
      ">행사 페이지 열기</a>
      <a id="detailRoute" href="#" target="_blank" rel="noopener noreferrer" style="
        text-align:center;
        text-decoration:none;
        padding:8px 10px;
        border-radius:999px;
        background:#f97316;
        color:#fff;
        font-size:0.85rem;
        font-weight:600;
      ">지도에서 길찾기</a>
    </div>
  `;

  document.body.appendChild(detailPanel);

  detailTitleEl    = detailPanel.querySelector("#detailTitle");
  detailMetaEl     = detailPanel.querySelector("#detailMeta");
  detailProgramEl  = detailPanel.querySelector("#detailProgram");
  detailDistanceEl = detailPanel.querySelector("#detailDistance");
  detailLinkEl     = detailPanel.querySelector("#detailLink");
  detailRouteEl    = detailPanel.querySelector("#detailRoute");
  detailCloseEl    = detailPanel.querySelector("#detailClose");

  detailCloseEl.addEventListener("click", () => {
    detailPanel.style.transform = "translateX(100%)";
  });
}


function openDetailPanel(ev, distanceKm) {
  ensureDetailPanel();

  // 제목
  detailTitleEl.textContent = ev.title || "(제목 없음)";

  // 메타 정보 (장소, 기간, 분류)
  detailMetaEl.innerHTML = `
    장소: ${ev.place || "장소 미상"}<br/>
    기간: ${ev.date || "기간 정보 없음"}<br/>
    분류: ${ev.codeName || "-"}
  `;

  // 프로그램 설명
  detailProgramEl.textContent = ev.program || "";

  // 거리 정보
  if (typeof distanceKm === "number") {
    detailDistanceEl.textContent = `내 위치로부터 약 ${distanceKm.toFixed(2)} km`;
  } else {
    detailDistanceEl.textContent = "";
  }

  // 🔹 1) ORG_LINK(= ev.url)가 있으면 그 주소로 바로 이동
  const rawUrl = ev.url && String(ev.url).trim();
  if (rawUrl) {
    // http/https 스킴이 없으면 https:// 붙여서 보정
    let href = rawUrl;
    if (!/^https?:\/\//i.test(href)) {
      href = "https://" + href;
    }
    detailLinkEl.href = href;
    detailLinkEl.textContent = "행사 페이지 열기";
  } else {
    // 🔹 2) ORG_LINK가 없으면 제목/장소 기준으로 구글 검색으로 fallback
    const query = encodeURIComponent(ev.title || ev.place || "서울 문화행사");
    detailLinkEl.href = `https://www.google.com/search?q=${query}`;
    detailLinkEl.textContent = "관련 정보 검색하기";
  }
  detailLinkEl.style.display = "block";  // 항상 버튼은 보이게

  // 길찾기: 장소명 기준으로 카카오맵 검색
  const q = encodeURIComponent(ev.place || ev.title || "서울");
  detailRouteEl.href = `https://map.kakao.com/?q=${q}`;

  // 슬라이드 인
  detailPanel.style.transform = "translateX(0)";
}


// ===== 리스트 렌더링 =====
let lastRendered = [];

function renderList(items) {
  lastRendered = items || [];

  if (!items.length) {
    countEl.textContent = "—";
    show("표시할 행사가 없습니다.");
    return;
  }

  countEl.textContent = `Top ${items.length}`;

  listEl.innerHTML = items.map((x, i) => {
    const ev = x.event;
    return `
      <li data-event-id="${toStr(ev.id)}">
        <b>${i + 1}. ${ev.title}</b><br/>
        ${ev.place || "장소 미상"} | ${ev.date || ""}<br/>
        <span class="muted">${ev.codeName || ""}</span><br/>
        거리: ${x.distanceKm.toFixed(2)} km
      </li>
    `;
  }).join("");

  const lis = listEl.querySelectorAll("li");

  lis.forEach(li => {
    li.addEventListener("click", () => {
      const id = li.getAttribute("data-event-id");
      if (!id) return;

      const marker = eventMarkers.get(id);
      if (!marker || !map) return;

      const pos = marker.getPosition();
      map.panTo(pos);
      marker.setZIndex(9999);

      lis.forEach(el => el.classList.remove("selected"));
      li.classList.add("selected");

      showRipple(pos);

      const found = lastRendered.find(x => toStr(x.event.id) === id);
      if (found) {
        openDetailPanel(found.event, found.distanceKm);
      }
    });
  });
}

// ===== 지역 셀렉트 옵션 구성 =====
function updateRegionOptions(events, centerGu) {
  if (!regionFilter) return;

  const prev = regionFilter.value || "all";

  const labelSet = new Set();
  events.forEach(ev => {
    if (ev.regionLabel) labelSet.add(ev.regionLabel);
  });
  const labels = Array.from(labelSet).sort((a, b) => a.localeCompare(b, "ko"));

  regionFilter.innerHTML = "";

  // 1) 전체
  const optAll = document.createElement("option");
  optAll.value = "all";
  optAll.textContent = "전체";
  regionFilter.appendChild(optAll);

  // 2) 내 주변 구 (행사와 관계없이 항상 한 줄 넣기)
  let nearValue = null;
  if (centerGu) {
    nearValue = `${centerGu} (내 주변)`;
    const opt = document.createElement("option");
    opt.value = nearValue;
    opt.textContent = nearValue;
    regionFilter.appendChild(opt);
  }

  // 3) 실제 행사 지역들
  labels.forEach(label => {
    if (label === centerGu) return; // 이미 "(내 주변)"으로 들어갔으니 중복 제거
    const opt = document.createElement("option");
    opt.value = label;
    opt.textContent = label;
    regionFilter.appendChild(opt);
  });

  // 4) 이전 선택 복원 로직
  const options = Array.from(regionFilter.options).map(o => o.value);

  if (options.includes(prev)) {
    regionFilter.value = prev;
    currentRegion = prev;
  } else if (nearValue && options.includes(nearValue)) {
    regionFilter.value = nearValue;
    currentRegion = nearValue;
  } else {
    regionFilter.value = "all";
    currentRegion = "all";
  }
}

// ===== 필터 적용 + 추천 계산 =====
async function applyFilterAndRender(center) {
  if (!allEventsWithLoc.length) {
    show("표시할 행사가 없습니다 (데이터 없음).");
    clearMarkers();
    return;
  }

  let subset = allEventsWithLoc;

  if (currentRegion !== "all") {
    const base = currentRegion.replace("(내 주변)", "").trim();
    subset = subset.filter(ev => ev.regionLabel === base);
  }

  // 2) 진행 중 필터 (체크박스가 있을 때만 적용)
  if (chkOngoing && chkOngoing.checked) {
    subset = subset.filter(ev => isEventOngoing(ev));
  }

  if (!subset.length) {
    show("선택한 지역에 표시할 행사가 없습니다.");
    clearMarkers();
    return;
  }

  const Module = await Reco();
  const engine = new Module.RecommendationEngine();
  const evVec  = new Module.CulturalEventVec();

  subset.forEach(e => {
    evVec.push_back({
      id:       toStr(e.id),
      title:    toStr(e.title),
      place:    toStr(e.place),
      date:     toStr(e.date),
      codeName: toStr(e.codeName),
      themeCode: "",
      program:  toStr(e.program),
      location: { lat: e.location.lat, lng: e.location.lng }
    });
  });

 const ranked = engine.recommendByLocation(
  center.lat,
  center.lng,
  evVec,
  999999, // radius 크게
  9999       // Top 5
);

// 🔹 추천 결과를 “원래 JS 이벤트”와 다시 매칭해서 url/regionLabel 보존
const byId = new Map();
subset.forEach(e => {
  byId.set(toStr(e.id), e);
});

const results = [];
for (let i = 0; i < ranked.size(); i++) {
  const r   = ranked.get(i);
  const rid = toStr(r.ev.id);

  // WASM에서 돌아온 r.ev 대신,
  // 우리가 처음에 만들었던 JS 이벤트 객체를 우선 사용
  const originalEv = byId.get(rid) || r.ev;

  results.push({
    event: originalEv,      // ← 이걸로 바꾸는 게 핵심
    distanceKm: r.distanceKm
  });
}

  if (!results.length) {
    show("표시할 행사가 없습니다 (추천 결과 0건).");
    clearMarkers();
    return;
  }

  drawMarkers(center, results);
  renderList(results);
}

// ===== 메인 실행 =====
async function runNearest5() {
  try {
    show("로딩중…");

    await loadKakao();
    const center = await getCenter();
    centerCache = center;

    if (!map) {
      createMap(center);
    }
    updateMyAddress(center);

    // 최초 1회: 데이터 로드 + 지오코딩
    if (!allEventsWithLoc.length) {
      show("서울 문화행사 데이터 불러오는 중…");
      let events = await fetchSeoulEvents();

      if (!events.length) {
        allEventsWithLoc = dummyEvents();
      } else {
        const candidates = events
          .filter(ev => ev.place && ev.place.length >= 3)
          .slice(0, 150);

        show("좌표 변환(지오코딩) 중…");
        for (const ev of candidates) {
          let pt = null;

          // 1차: 원래 장소명
          if (ev.place && ev.place.length >= 3) {
            pt = await geocodePlace(ev.place);
          }

          // 2차: regionLabel (동작구, 연서로 등)만 단독으로 지오코딩
          if (!pt && ev.regionLabel) {
            pt = await geocodePlace(ev.regionLabel);
          }

          // 3차: 행사 제목으로 한 번 더 시도
          if (!pt && ev.title) {
            pt = await geocodePlace(ev.title);
          }

          if (pt) {
            ev.location = pt;
          }
        }

        allEventsWithLoc = candidates.filter(
          e =>
            Number.isFinite(e.location.lat) &&
            Number.isFinite(e.location.lng)
        );

        if (!allEventsWithLoc.length) {
          allEventsWithLoc = dummyEvents();
        }
      }

      // ★ 지역 선택 옵션 구성 (전체 + 내 주변 + 행사 지역들)
      const centerGu = await getCenterRegionLabel(center);
      updateRegionOptions(allEventsWithLoc, centerGu);
    }

    // 현재 셀렉트 상태 반영
    if (regionFilter) {
      currentRegion = regionFilter.value || "all";
    }

    await applyFilterAndRender(center);

  } catch (err) {
    console.error(err);
    show("❌ 오류 : " + (err.message || err));
  }
}

// ===== 이벤트 바인딩 =====
btnFind.addEventListener("click", runNearest5);

if (regionFilter) {
  regionFilter.addEventListener("change", () => {
    currentRegion = regionFilter.value || "all";
    if (centerCache) {
      applyFilterAndRender(centerCache);
    }
  });
}

if (chkOngoing) {
  chkOngoing.addEventListener("change", () => {
    if (centerCache) {
      applyFilterAndRender(centerCache);
    }
  });
}

// 첫 로딩 시 자동 실행
runNearest5();