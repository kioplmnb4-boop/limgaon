"""진짜 윈도우에서 exe를 켜 보는 시험 (깃허브 윈도우에서만 쓴다)"""
import ctypes, ctypes.wintypes as W, glob, http.client, json, os, subprocess, sys, time
sys.stdout.reconfigure(encoding='utf-8'); os.environ['PATH'] += r';C:\Program Files\Git\usr\bin;C:\Program Files\Git\mingw64\bin'
import fake_lol as F
from PIL import ImageGrab
U = ctypes.windll.user32; U.SetProcessDPIAware(); OUT = 'out'; bad = 0
def ok(n, c, x=''):
    global bad; bad += not c; print('통과' if c else '실패 <<<<', n, x, flush=True)
def shot(n): ImageGrab.grab().save(f'{OUT}/{n}.png')
def wins():
    r = []
    @ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
    def f(h, _):
        if U.IsWindowVisible(h):
            t = ctypes.create_unicode_buffer(300); U.GetWindowTextW(h, t, 300); c = ctypes.create_unicode_buffer(100); U.GetClassNameW(h, c, 100)
            if c.value == 'Chrome_WidgetWin_1' and t.value: q = W.RECT(); U.GetWindowRect(h, ctypes.byref(q)); r.append((h, t.value, (q.left, q.top, q.right, q.bottom)))
        return True
    U.EnumWindows(f, 0); return r
def procs(): return subprocess.run(['tasklist', '/fi', 'imagename eq lol_link.exe', '/fo', 'csv', '/nh'], capture_output=True, text=True).stdout.count('lol_link.exe')
def state():
    c = http.client.HTTPConnection('127.0.0.1', 21987, timeout=30); c.request('GET', '/state?v=0', headers={'Origin': 'https://lolhelper-kr.onrender.com'}); return json.loads(c.getresponse().read())
def until(f, n=60):
    for _ in range(n * 2):
        try:
            if f(): return True
        except Exception: pass
        time.sleep(.5)
    return False
def text():
    """창에 보이는 글자를 읽는다"""
    import uiautomation as A
    w = A.WindowControl(searchDepth=1, SubName='롤 맞라인'); out = []
    def go(c, d=0):
        if d > 24: return
        for x in c.GetChildren():
            if x.Name: out.append(x.Name)
            go(x, d + 1)
    go(w); return '\n'.join(out)
def press(name, exact=True):
    import uiautomation as A
    for root in A.GetRootControl().GetChildren():
        b = root.ButtonControl(searchDepth=30, **({'Name': name} if exact else {'SubName': name}))
        if b.Exists(2, .3): b.Click(simulateMove=False); return True
    return False

class Sleepy(__import__('http.server').server.BaseHTTPRequestHandler):
    t0 = None; hits = []
    def log_message(self, *a): pass
    def do_GET(self):
        C = Sleepy; C.t0 = C.t0 or time.time(); up = time.time() - C.t0 > 14; C.hits.append((self.path, up)); b = (b'{"ok":true}' if self.path == '/healthz' else '<title>시험 사이트</title>안녕'.encode()) if up else b'<h1>502</h1>'
        self.send_response(200 if up else 502); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
def splash():
    r = []
    @ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
    def f(h, _):
        c = ctypes.create_unicode_buffer(100); U.GetClassNameW(h, c, 100)
        if c.value.startswith('Tk') and U.IsWindowVisible(h): r.append(h)
        return True
    U.EnumWindows(f, 0); return r
import http.server, threading
def sleepy():
    Sleepy.t0 = None; Sleepy.hits = []
hs = http.server.ThreadingHTTPServer(('127.0.0.1', 8500), Sleepy); threading.Thread(target=hs.serve_forever, daemon=True).start()
open('dist/설정.txt', 'w', encoding='utf-8').write('site=http://127.0.0.1:8500\n')
q0 = subprocess.Popen([os.path.abspath('dist/lol_link.exe')]); ok('자는 동안 안내 창', until(splash, 20)); time.sleep(2); shot('0'); ok('자는 동안 사이트 창은 안 열림', not wins(), wins())
ok('깨어나면 열림', until(lambda: any('시험 사이트' in x[1] for x in wins()), 40), wins()); ok('안내 창은 닫힘', not splash()); ok('502 화면은 안 보임', all(up for p, up in Sleepy.hits if p != '/healthz'), Sleepy.hits[-3:]); time.sleep(4)
for x in wins(): U.PostMessageW(x[0], 0x10, 0, 0)
ok('끝남', until(lambda: procs() == 0, 30)); sleepy(); Sleepy.t0 = time.time() + 900
subprocess.Popen([os.path.abspath('dist/lol_link.exe')]); until(splash, 20); [U.PostMessageW(h, 0x10, 0, 0) for h in splash()]; ok('안내 창을 닫으면 끝남', until(lambda: procs() == 0, 45) and not wins(), (procs(), wins())); os.remove('dist/설정.txt')
print('화면', U.GetSystemMetrics(0), U.GetSystemMetrics(1), '배율', U.GetDpiForSystem() / 96)
F.client(r'C:\Riot Games\League of Legends'); F.live(2999)
exe = os.path.abspath('dist/lol_link.exe'); print('크기', os.path.getsize(exe) // 1024, 'KB')
p = subprocess.Popen([exe]); ok('사이트에 답함', until(lambda: state()['phase'] == 'client', 40), state())
ok('창이 뜸', until(lambda: any('롤 맞라인' in x[1] for x in wins()), 120), wins()); time.sleep(6); shot('1')
w = [x for x in wins() if '롤 맞라인' in x[1]]
if w: l, t, r, b = w[0][2]; ok('1600x900', abs(r - l - 1600) <= 16 and abs(b - t - 900) <= 16, (r - l, b - t))
ok('검은 창 없음', not any('lol_link' in x[1] for x in wins()))
ok('연결하기 누르기', press('연결하기')); time.sleep(3); shot('2')
ok('허용 누르기', press('Allow') or press('허용')); time.sleep(4); shot('3'); T = text(); ok('롤과 연결됨', '롤과 연결됐어요' in T, T[:300] if '롤과 연결됐어요' not in T else '')
F.G.update(phase='ChampSelect', session=F.sel(['Jinx', 'Garen', 'LeeSin', 'Ahri', 'Thresh'], ['Caitlyn', 'Darius', 'Lulu', 'Zed', ''])); time.sleep(9); shot('4'); T = text(); ok('픽창', '픽창을 받고' in T and '상대 4명' in T)
F.G.update(phase='InProgress', live=F.pl('ORDER', [('Jinx', 'BOTTOM', '나야#KR1'), ('Garen', 'TOP', 'a#1'), ('LeeSin', 'JUNGLE', 'b#1'), ('Ahri', 'MIDDLE', 'c#1'), ('Thresh', 'UTILITY', 'd#1')]) + F.pl('CHAOS', [('Darius', 'TOP', 'e#1'), ('Vi', 'JUNGLE', 'f#1'), ('Zed', 'MIDDLE', 'g#1'), ('Caitlyn', 'BOTTOM', 'h#1'), ('Lulu', 'UTILITY', 'i#1')]))
time.sleep(14); shot('5'); T = text(); ok('게임 확정', '확정했어요' in T and '게임에서 확인함' in T)
n = procs(); q = subprocess.Popen([exe]); time.sleep(14); shot('6'); ok('두 번 켜도 프로그램은 하나', q.poll() is not None and procs() == n, (n, procs()))
for x in wins():
    if '롤 맞라인' in x[1]: U.PostMessageW(x[0], 0x10, 0, 0)
ok('창을 닫으면 끝남', until(lambda: procs() == 0, 30), (procs(), wins()))
subprocess.Popen([exe]); ok('다시 켜기', until(lambda: state()['phase'] == 'game', 60)); time.sleep(12); shot('7'); T = text(); ok('허용은 다시 안 물어봄', '확정했어요' in T, T[:200] if '확정했어요' not in T else '')
F.G.update(live=None, phase='Lobby'); time.sleep(6); F.G.update(session=F.sel(['Jinx', '', '', '', ''], ['', '', '', '', ''], lock=True, sp=(7, 4)), phase='ChampSelect')
me = lambda: F.G['session']['myTeam'][0]; mine = lambda: [x for x in F.G['pages'] if x['name'].startswith('맞라인 도우미')]
ok('룬이 자동으로 들어감', until(lambda: mine() and F.G['cur'] == mine()[0]['id'], 60), F.G['pages']); ok('스펠, 점멸은 F 그대로', until(lambda: me()['spell2Id'] == 4 and me()['spell1Id'] != 7, 10), (me()['spell1Id'], me()['spell2Id']))
time.sleep(3); shot('8'); ok('내 룬은 그대로', F.G['pages'][0]['name'] == '내 룬'); T = text(); ok('화면에도 표시', '롤에 넣었어요' in T, '' if '롤에 넣었어요' in T else T[:300])
print(open(os.path.join(os.environ['LOCALAPPDATA'], 'LolHelper', '기록.txt'), encoding='utf-8').read())
for x in wins(): U.PostMessageW(x[0], 0x10, 0, 0)
print('실패', bad)
