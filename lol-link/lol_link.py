"""롤 맞라인 도우미 - 롤 연동 프로그램

하는 일
 1. 내 PC에 켜진 롤 클라이언트에게 "지금 픽창이야? 누가 뭘 골랐어?"를 물어본다.
 2. 그 답을 1600x900 창에 띄운 사이트에 알려 준다. 사이트가 픽을 자동으로 채운다.
 3. 사이트가 고른 룬과 스펠을 픽창에서 롤에 넣어 준다. 사이트에서 끌 수 있다.

지키는 것
 - 롤에서 바꾸는 것은 룬과 스펠뿐이다. 픽, 밴, 수락 같은 것을 대신 누르지 않는다.
 - 룬은 '맞라인 도우미'라는 전용 페이지에만 넣는다. 내가 만든 룬 페이지는 고치거나 지우지 않는다.
 - 점멸은 지금 쓰는 키(D나 F)에 그대로 둔다. 내가 직접 바꾼 룬이나 스펠은 자동으로 덮어쓰지 않는다.
 - 게임 메모리를 읽지 않는다. 라이엇이 PC 안에서만 열어 주는 주소(127.0.0.1)만 쓴다.
 - 소환사 이름은 사이트로 보내지 않는다. 챔피언과 포지션만 보낸다.
 - 설정.txt에 적은 사이트만 이 프로그램에 물어볼 수 있다.
"""
import base64, http.client, json, os, re, ssl, subprocess, sys, threading, time, urllib.request, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

EXE = getattr(sys, 'frozen', False)            # exe로 만든 것이면 True
HERE = Path(sys.executable if EXE else __file__).resolve().parent
DATA = Path(os.environ.get('LOCALAPPDATA') or HERE) / 'LolHelper'   # 창의 로그인 정보와 기록을 두는 곳
PORT = 21987                                   # 사이트와 약속한 번호. 바꾸면 연결되지 않는다
LANE = {'TOP': 'TOP', 'JUNGLE': 'JUNGLE', 'MIDDLE': 'MID', 'BOTTOM': 'ADC', 'UTILITY': 'SUP'}
RIFT = 11                                      # 소환사의 협곡 지도 번호
PAGE = '맞라인 도우미'                          # 룬을 넣는 전용 페이지 이름
STYLES = {8000, 8100, 8200, 8300, 8400}        # 정밀, 지배, 마법, 영감, 결의
FLASH = 4
SPELLS = {1, 3, FLASH, 6, 7, 11, 12, 14, 21}   # 정화, 탈진, 점멸, 유체화, 회복, 강타, 순간이동, 점화, 방어막


# ---------- 기록 ----------
def say(text):
    """exe는 검은 창이 없어서 파일에 적는다. 안 될 때 이 파일을 보면 된다"""
    if sys.stdout:
        print(text)
    try:
        DATA.mkdir(parents=True, exist_ok=True); f = DATA / '기록.txt'
        if f.exists() and f.stat().st_size > 200_000:
            f.unlink()
        with f.open('a', encoding='utf-8') as h:
            h.write(time.strftime('%m-%d %H:%M:%S  ') + text + '\n')
    except OSError:
        pass


def alert(text):
    """켜지 못했을 때 알림 창으로 알려 준다"""
    say(text)
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, text, '롤 맞라인 도우미', 0x30)
    except Exception:
        pass


# ---------- 설정 ----------
def settings():
    s = {'site': 'https://lolhelper-kr.onrender.com', 'lol': '', 'size': '1600x900'}
    try:
        for line in (HERE / '설정.txt').read_text(encoding='utf-8-sig').splitlines():
            k, eq, v = line.partition('=')
            if eq and k.strip() in s and v.strip():
                s[k.strip()] = v.strip()
    except OSError:
        pass
    u = urlsplit(s['site'])
    s['origin'] = f'{u.scheme}://{u.netloc}'
    m = re.fullmatch(r'(\d{3,4})\s*[xX*]\s*(\d{3,4})', s['size'])
    s['w'], s['h'] = (int(m[1]), int(m[2])) if m else (1600, 900)
    return s


# ---------- 롤 클라이언트에게 묻기 ----------
def ask(port, path, password=None, wait=2, method='GET', body=None):
    """내 PC의 롤에게 물어본다. 답이 없거나 틀리면 None, 답이 비어 있으면 True"""
    # 롤이 스스로 만든 인증서를 써서 확인을 건너뛴다. 상대가 항상 내 PC(127.0.0.1)라서 밖으로 나가지 않는다
    tls = ssl.create_default_context(); tls.check_hostname = False; tls.verify_mode = ssl.CERT_NONE
    c = http.client.HTTPSConnection('127.0.0.1', port, timeout=wait, context=tls)
    try:
        h = {'Accept': 'application/json'}
        if password:
            h['Authorization'] = 'Basic ' + base64.b64encode(f'riot:{password}'.encode()).decode()
        if body is not None:
            body = json.dumps(body).encode(); h['Content-Type'] = 'application/json'
        c.request(method, path, body=body, headers=h)
        r = c.getresponse(); text = r.read()
        return (json.loads(text) if text.strip() else True) if 200 <= r.status < 300 else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        c.close()


def lol_folders(extra=''):
    """롤이 깔린 폴더를 찾는다"""
    out = [extra] if extra else []
    data = Path(os.environ.get('ProgramData', r'C:\ProgramData')) / 'Riot Games'
    try:
        out += list(json.loads((data / 'RiotClientInstalls.json').read_text(encoding='utf-8')).get('associated_client', {}))
    except (OSError, ValueError, AttributeError):
        pass
    try:
        t = (data / 'Metadata/league_of_legends.live/league_of_legends.live.product_settings.yaml').read_text(encoding='utf-8')
        m = re.search(r'product_install_full_path:\s*"?([^"\r\n]+)', t)
        out += [m[1].strip()] if m else []
    except OSError:
        pass
    out += [rf'{d}:\Riot Games\League of Legends' for d in 'CDEFG']
    return out


def lockfile(extra=''):
    """클라이언트가 켜지면 폴더에 lockfile이 생긴다. 안에 번호와 비밀번호가 적혀 있다 (이름:번호:포트:비밀번호:https)"""
    for f in lol_folders(extra):
        try:
            p = (Path(f) / 'lockfile').read_text(encoding='utf-8').strip().split(':')
            if len(p) == 5 and p[0].startswith('LeagueClient'):
                return int(p[2]), p[3]
        except (OSError, ValueError):
            continue
    return None


def read_select(s):
    """픽창 -> 챔피언 번호와 포지션만 남긴다"""
    def one(p):
        return {'c': p.get('championId') or p.get('championPickIntent') or 0, 'r': LANE.get(str(p.get('assignedPosition') or '').upper(), '')}
    mine = s.get('myTeam') or []; me = s.get('localPlayerCellId')
    my = next((p for p in mine if p.get('cellId') == me), None)
    # 내 챔피언을 확정했는지. 고르는 중(커서만 올린 상태)에는 룬을 넣지 않는다
    lock = bool(my and my.get('championId')) and any(a.get('actorCellId') == me and a.get('type') == 'pick' and a.get('completed') for g in s.get('actions') or [] for a in g)
    return {'phase': 'select', 'me': {**(one(my) if my else {'c': 0, 'r': ''}), 'lock': lock},
            'ally': [one(p) for p in mine if p is not my], 'foe': [one(p) for p in s.get('theirTeam') or []]}


def read_game(players, name):
    """게임 중 -> 열 명의 챔피언과 실제 포지션. 이름은 내가 누구인지 찾을 때만 쓰고 버린다"""
    def one(p):
        return {'c': str(p.get('rawChampionName') or '').rsplit('_', 1)[-1], 'r': LANE.get(str(p.get('position') or '').upper(), '')}
    def is_me(p):
        return name and name in (p.get('riotId'), p.get('summonerName'), p.get('riotIdGameName'))
    my = next((p for p in players if is_me(p)), None)
    if not my:
        return None
    return {'phase': 'game', 'me': one(my), 'ally': [one(p) for p in players if p is not my and p.get('team') == my.get('team')],
            'foe': [one(p) for p in players if p.get('team') != my.get('team')]}


def my_spells(s):
    """픽창에서 내가 지금 고른 스펠 두 개 [D, F]"""
    my = next((p for p in s.get('myTeam') or [] if p.get('cellId') == s.get('localPlayerCellId')), None) if isinstance(s, dict) else None
    return [my.get('spell1Id') or 0, my.get('spell2Id') or 0] if my else None


def order(want, now, flash):
    """넣을 스펠의 자리를 정한다. 점멸은 지금 자리(없으면 마지막으로 쓰던 자리)에, 이미 있는 스펠은 그 자리에 둔다"""
    a, b = want
    if FLASH in want:
        at = now.index(FLASH) if FLASH in now else flash; other = b if a == FLASH else a
        return [FLASH, other] if at == 0 else [other, FLASH]
    return [b, a] if now[0] == b or now[1] == a else [a, b]


def check(b):
    """사이트가 보낸 룬과 스펠이 말이 되는지 본다. 아니면 None"""
    if not isinstance(b, dict):
        return None
    num = lambda v: isinstance(v, int) and not isinstance(v, bool)
    r, s, out = b.get('runes'), b.get('spells'), {'auto': b.get('auto') is True, 'name': re.sub(r'[^\w ]', '', str(b.get('name') or ''))[:12]}
    if r is not None:
        ok = isinstance(r, dict) and num(r.get('p')) and num(r.get('s')) and r['p'] in STYLES and r['s'] in STYLES and r['p'] != r['s'] and isinstance(r.get('ids'), list) and len(r['ids']) == 9 and all(num(x) and 5000 <= x < 10000 for x in r['ids'])
        if not ok:
            return None
        out['runes'] = {'primaryStyleId': r['p'], 'subStyleId': r['s'], 'selectedPerkIds': r['ids']}
    if s is not None:
        if not (isinstance(s, list) and len(s) == 2 and s[0] != s[1] and all(num(x) and x in SPELLS for x in s)):
            return None
        out['spells'] = s
    return out


class Watcher:
    """롤을 계속 보다가 바뀌면 사이트에 알린다"""
    def __init__(self, folder='', live_port=2999, say=say):
        self.folder, self.live_port, self.say = folder, live_port, say
        self.cv = threading.Condition(); self.v = int(time.time() * 10); self.game = 0; self.rift = True
        self.now = {'phase': 'none'}; self.told = None; self.stop = False; self.seen = time.time()   # seen: 사이트가 마지막으로 물어본 때
        self.put_r = self.put_s = None; self.one = threading.Lock()      # 이번 판에 내가 넣은 룬과 스펠
        try: self.flash = 0 if (DATA / '점멸.txt').read_text(encoding='utf-8').strip() == 'D' else 1
        except OSError: self.flash = 1

    def put(self, st):
        """바뀐 것이 있을 때만 번호(v)를 올린다"""
        old = self.now
        if st['phase'] in ('select', 'game'):
            # 새 픽창이거나, 픽창 없이 바로 시작한 게임이면 새 판으로 친다
            if old['phase'] not in ('select', 'game', 'load') or (st['phase'] == 'select' and old['phase'] == 'game'):
                self.game += 1; self.put_r = self.put_s = None
            st['s'] = f'{self.start}-{self.game}'
        if st != old:
            with self.cv:
                self.now = st; self.v += 1; self.cv.notify_all()
        if st['phase'] != self.told:
            self.told = st['phase']
            self.say({'none': '롤 클라이언트를 기다리는 중이에요. 롤을 켜 주세요.', 'client': '롤 클라이언트와 연결됐어요. 픽창을 기다리는 중이에요.', 'select': '픽창이 열렸어요. 사이트에 픽을 보내고 있어요.',
                      'load': '게임을 불러오는 중이에요.', 'game': '게임이 시작됐어요. 열 명의 챔피언과 포지션을 보냈어요.', 'other': '소환사의 협곡이 아니라서 이번 판은 쉬어요.'}[st['phase']])

    start = f'{int(time.time())}'

    def look(self):
        """지금 상태를 한 번 본다. 다음에 볼 때까지 쉴 시간(초)을 돌려준다"""
        key = lockfile(self.folder)
        phase = ask(key[0], '/lol-gameflow/v1/gameflow-phase', key[1]) if key else None
        if phase == 'ChampSelect':
            if self.now['phase'] not in ('select', 'other'):
                g = ask(key[0], '/lol-gameflow/v1/session', key[1]) or {}
                m = (g.get('map') or {}).get('id') or ((g.get('gameData') or {}).get('queue') or {}).get('mapId')
                self.rift = m in (None, 0, RIFT)
            if not self.rift:
                self.put({'phase': 'other'}); return 3
            s = ask(key[0], '/lol-champ-select/v1/session', key[1])
            if s and s.get('myTeam'):
                self.put(read_select(s)); self.see_flash(my_spells(s))
            return 0.8
        # 게임 중에는 클라이언트가 꺼져 있을 수도 있어서 게임에 직접 물어본다
        if phase in ('GameStart', 'InProgress', 'Reconnect') or phase is None:
            stats = ask(self.live_port, '/liveclientdata/gamestats', wait=1)
            if stats:
                if stats.get('mapNumber') not in (None, 0, RIFT):
                    self.put({'phase': 'other'}); return 5
                st = read_game(ask(self.live_port, '/liveclientdata/playerlist') or [], ask(self.live_port, '/liveclientdata/activeplayername'))
                if st:
                    self.put(st); return 5
            if phase and self.now['phase'] in ('select', 'load', 'game'):
                self.put({**self.now, 'phase': 'load'}); return 2
            if phase and self.now['phase'] == 'other':
                return 3
        self.put({'phase': 'client' if phase else 'none'})
        return 1.5 if phase else 3

    def see_flash(self, sp):
        """점멸을 D와 F 가운데 어디에 두는 사람인지 기억한다"""
        if sp and FLASH in sp and sp.index(FLASH) != self.flash:
            self.flash = sp.index(FLASH)
            try: DATA.mkdir(parents=True, exist_ok=True); (DATA / '점멸.txt').write_text('DF'[self.flash], encoding='utf-8')
            except OSError: pass

    def apply(self, b):
        """사이트가 고른 룬과 스펠을 넣는다. 픽창에서만 된다"""
        with self.one:
            key = lockfile(self.folder)
            if not key or self.now['phase'] != 'select':
                return {'ok': False, 'why': 'phase'}
            to = lambda path, method='GET', body=None: ask(key[0], path, key[1], 4, method, body)
            out = {'ok': True}
            if 'runes' in b: out['runes'] = self.runes(to, b['runes'], f'{PAGE} {b["name"]}'.strip(), b['auto'])
            if 'spells' in b: out['spells'] = self.spells(to, b['spells'], b['auto'])
            self.say(f'룬과 스펠 넣기({b["name"]}): 룬 {out.get("runes")}, 스펠 {out.get("spells")}')
            return out

    def runes(self, to, want, name, auto):
        now = to('/lol-perks/v1/currentpage'); now = now if isinstance(now, dict) else {}
        ids = lambda p: (p.get('id'), p.get('primaryStyleId'), p.get('subStyleId'), tuple(p.get('selectedPerkIds') or []))
        ours = lambda p: str(p.get('name') or '').startswith(PAGE) and p.get('isDeletable', True)
        if auto and self.put_r and ids(now) != self.put_r:
            return 'user'                          # 넣은 뒤에 직접 바꿨으면 그대로 둔다
        if ours(now) and ids(now)[1:] == (want['primaryStyleId'], want['subStyleId'], tuple(want['selectedPerkIds'])) and now.get('name') == name:
            self.put_r = ids(now); return 'same'
        pages = to('/lol-perks/v1/pages')
        if not isinstance(pages, list):
            return 'fail'
        old = [p for p in pages if ours(p)]
        if not old:                                # 빈자리가 없으면 남의 페이지를 지우지 않고 알려 준다
            inv = to('/lol-perks/v1/inventory'); inv = inv if isinstance(inv, dict) else {}
            if inv.get('canAddCustomPage') is False or (inv.get('ownedPageCount') and inv.get('customPageCount', 0) >= inv['ownedPageCount']):
                return 'full'
        for p in old:                              # 전용 페이지는 지우고 새로 만들어야 롤 화면에 바로 보인다
            to(f'/lol-perks/v1/pages/{int(p["id"])}', 'DELETE')
        made = to('/lol-perks/v1/pages', 'POST', {'name': name, 'current': True, **want})
        if not isinstance(made, dict) or not made.get('id'):
            return 'fail'
        to('/lol-perks/v1/currentpage', 'PUT', made['id'])
        now = to('/lol-perks/v1/currentpage'); now = now if isinstance(now, dict) else {}
        if now.get('id') != made['id'] or now.get('isValid') is False:
            return 'fail'
        self.put_r = ids(now); return 'done'

    def spells(self, to, want, auto):
        now = my_spells(to('/lol-champ-select/v1/session'))
        if not now:
            return 'fail'
        if auto and self.put_s and now != self.put_s:
            return 'user'
        new = order(want, now, self.flash)
        if new == now:
            self.put_s = now; return 'same'
        if not to('/lol-champ-select/v1/session/my-selection', 'PATCH', {'spell1Id': new[0], 'spell2Id': new[1]}):
            return 'fail'
        now = my_spells(to('/lol-champ-select/v1/session'))
        if now != new:
            return 'fail'
        self.put_s = new; return 'done'

    def run(self):
        while not self.stop:
            try:
                rest = self.look()
            except Exception as e:                 # 롤이 답하는 모양이 바뀌어도 프로그램이 꺼지지 않게 한다
                self.say(f'잠깐 문제가 있었어요: {type(e).__name__} {e}'); rest = 5
            time.sleep(rest)

    def wait(self, v, sec=20):
        """사이트가 이미 아는 번호(v)면 바뀔 때까지 기다렸다가 알려 준다"""
        self.seen = time.time()
        with self.cv:
            self.cv.wait_for(lambda: self.v != v, sec)
            self.seen = time.time()
            return {**self.now, 'v': self.v, 'can': 1}   # can: 룬과 스펠을 넣을 수 있는 버전


# ---------- 사이트에 알려 주기 ----------
def server(w, origin, port=PORT):
    class H(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        def log_message(self, *a): pass
        def ok(self):
            # 다른 사이트가 몰래 물어보지 못하게, 설정한 사이트에서 온 요청에만 답한다
            return self.headers.get('Origin') == origin and self.headers.get('Host') in (f'127.0.0.1:{port}', f'localhost:{port}')
        def send(self, code, obj=None, extra=()):
            b = json.dumps(obj).encode() if obj is not None else b''
            self.send_response(code); self.send_header('Content-Length', str(len(b))); self.send_header('Cache-Control', 'no-store'); self.send_header('Vary', 'Origin')
            if code != 403:
                self.send_header('Access-Control-Allow-Origin', origin)
            if b:
                self.send_header('Content-Type', 'application/json')
            for k, v in extra:
                self.send_header(k, v)
            self.end_headers(); self.wfile.write(b)
        def do_OPTIONS(self):
            self.send(204, None, [('Access-Control-Allow-Methods', 'GET, POST'), ('Access-Control-Allow-Headers', 'Content-Type'), ('Access-Control-Allow-Private-Network', 'true')]) if self.ok() else self.send(403)
        def do_GET(self):
            u = urlsplit(self.path)
            if not self.ok(): return self.send(403)
            if u.path != '/state': return self.send(404, {})
            try: v = int(parse_qs(u.query).get('v', ['0'])[0])
            except ValueError: v = 0
            try: self.send(200, w.wait(v))
            except OSError: pass                   # 기다리는 동안 창을 닫은 경우
        def do_POST(self):
            n = int(self.headers.get('Content-Length') or 0) if (self.headers.get('Content-Length') or '0').isdigit() else 0
            body = self.rfile.read(min(n, 4096))
            if not self.ok(): return self.send(403)
            if self.path != '/apply': return self.send(404, {})
            try: b = check(json.loads(body)) if n <= 4096 else None
            except ValueError: b = None
            if not b: return self.send(400, {'ok': False, 'why': 'bad'})
            try: self.send(200, w.apply(b))
            except OSError: pass
    class S(ThreadingHTTPServer):
        daemon_threads = True; allow_reuse_address = os.name != 'nt'
    return S(('127.0.0.1', port), H)


# ---------- 사이트 깨우기 ----------
# 사이트가 무료 서버에 있어서 15분쯤 아무도 안 쓰면 잠든다. 자는 동안 창을 열면 502 오류가 보여서, 깨어난 걸 확인하고 연다
def awake(origin, wait):
    try:
        with urllib.request.urlopen(urllib.request.Request(origin + '/healthz', headers={'User-Agent': 'lol-link'}), timeout=wait) as r:
            return r.status == 200 and b'"ok"' in r.read(60)
    except (OSError, ValueError, http.client.HTTPException):
        return False


def wake(origin, limit=120):
    """깨어날 때까지 작은 안내 창을 띄운다. 안내 창을 닫으면 False"""
    if awake(origin, 3):
        return True
    say('사이트가 자고 있어서 깨우는 중이에요.'); st = {'up': False, 'quit': False}; t = time.time()

    def poll():
        while not st['up'] and not st['quit'] and time.time() - t < limit:
            st['up'] = awake(origin, 30)
            if not st['up']: time.sleep(2)
    w = threading.Thread(target=poll, daemon=True); w.start()
    try:
        import tkinter as tk
        from tkinter import ttk
        r = tk.Tk(); r.title('롤 맞라인 도우미'); r.configure(bg='#faf5e9'); r.resizable(False, False)
        try: r.iconbitmap(sys.executable)
        except tk.TclError: pass
        x, y = (r.winfo_screenwidth() - 440) // 2, (r.winfo_screenheight() - 170) // 2; r.geometry(f'440x170+{x}+{y}')
        tk.Label(r, text='사이트를 깨우는 중이에요', bg='#faf5e9', fg='#3b2417', font=('맑은 고딕', 15, 'bold')).pack(pady=(28, 4))
        note = tk.Label(r, text='무료 서버라 쉬고 있었어요. 보통 1분 안에 열려요.', bg='#faf5e9', fg='#70563f', font=('맑은 고딕', 10)); note.pack()
        b = ttk.Progressbar(r, mode='indeterminate', length=340); b.pack(pady=18); b.start(12)

        def tick():
            if not w.is_alive(): r.destroy(); return
            if time.time() - t > 60: note.config(text='평소보다 오래 걸려요. 인터넷이 연결돼 있는지 봐주세요.')
            r.after(300, tick)

        def close(): st['quit'] = True; r.destroy()
        r.protocol('WM_DELETE_WINDOW', close); r.after(300, tick); r.mainloop()
    except Exception as e:                         # 안내 창을 못 띄워도 기다리기는 한다
        say(f'안내 창을 못 띄웠어요: {type(e).__name__}'); w.join()
    say('사이트가 깨어났어요.' if st['up'] else '안내 창을 닫아서 끝낼게요.' if st['quit'] else '사이트가 아직 안 깨어났어요. 창은 열어 볼게요.')
    return not st['quit']


# ---------- 창 ----------
def browser():
    """윈도우에 원래 있는 Edge를 주소창 없는 창으로 쓴다. 없으면 크롬"""
    roots = [os.environ.get(k) for k in ('ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA')]
    for rel in (r'Microsoft\Edge\Application\msedge.exe', r'Google\Chrome\Application\chrome.exe'):
        for r in roots:
            if r and (Path(r) / rel).is_file():
                return str(Path(r) / rel)
    return None


def scale():
    """윈도우 화면 배율. 150%면 1.5"""
    try:
        import ctypes
        ctypes.windll.user32.SetProcessDPIAware()
        return max(1.0, ctypes.windll.user32.GetDpiForSystem() / 96)
    except Exception:
        return 1.0


def window(s):
    """1600x900 창을 연다. 그 창이 닫힐 때까지 기다릴 수 있게 돌려준다"""
    url = s['origin'] + '/?link=1#home'; exe = browser()
    if not exe:
        webbrowser.open(url); return None
    k = scale(); home = DATA / 'window'
    return subprocess.Popen([exe, f'--app={url}', f'--window-size={round(s["w"] / k)},{round(s["h"] / k)}', f'--user-data-dir={home}',
                             '--no-first-run', '--no-default-browser-check', '--disable-background-mode'])


def main():
    s = settings(); say(f'켰어요. 사이트: {s["origin"]}')
    w = Watcher(s['lol']); srv = None

    def serve():
        """사이트에 답할 준비를 한다. 먼저 켠 프로그램이 있으면 None"""
        try:
            v = server(w, s['origin'])
        except OSError:
            return None
        for f in (v.serve_forever, w.run):
            threading.Thread(target=f, daemon=True).start()
        return v

    srv = serve()
    if not wake(s['origin']):
        return
    p = window(s); t = pinged = time.time(); closed = 0
    say(f'{s["w"]}x{s["h"]} 창을 열었어요.' if p else 'Edge나 크롬을 못 찾아서 기본 브라우저로 열었어요.')
    while True:
        time.sleep(1); srv = srv or serve()
        # 롤을 켜 둔 동안(또는 창을 연 지 1시간까지)에는 사이트가 잠들지 않게 10분마다 두드린다
        if time.time() - pinged > 600 and (w.now['phase'] != 'none' or time.time() - t < 3600):
            pinged = time.time(); threading.Thread(target=awake, args=(s['origin'], 30), daemon=True).start()
        if p and p.poll() is None:                 # 창이 열려 있다
            continue
        closed = closed or time.time()
        if not srv:                                # 먼저 켠 프로그램이 창을 맡았다
            say('이미 켜져 있어서 창만 새로 열었어요.'); return
        if p and closed - t >= 8:
            break
        # 전에 열어 둔 창에 합쳐지면 닫혔는지 바로 알 수 없다. 사이트가 10분 동안 안 물어보면 끝낸다
        if time.time() - w.seen > 600:
            break
    w.stop = True; say('창이 닫혀서 프로그램도 끝낼게요.')


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        alert(f'켜지 못했어요.\n{type(e).__name__}: {e}'); sys.exit(1)
