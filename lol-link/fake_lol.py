# 시험용 가짜 롤: 클라이언트(lockfile, https)와 게임 중 주소를 흉내 낸다. 포트와 응답은 G를 바꿔 조절
import http.server,ssl,threading,json,base64,subprocess,os,tempfile
TD=tempfile.gettempdir().replace('\\','/')+'/'
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',TD+'fl.key','-out',TD+'fl.crt','-days','2','-subj','/CN=rclient'],capture_output=True,env={**os.environ,'MSYS_NO_PATHCONV':'1','MSYS2_ARG_CONV_EXCL':'*'})
G={'phase':'None','session':None,'map':11,'live':None,'me':'나야#KR1','livemap':11,'hits':[]}
def mk(port,pw):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(s,*a):pass
        def do_GET(s):
            G['hits'].append((port,s.command,s.path));r=None
            if pw and s.headers.get('Authorization')!='Basic '+base64.b64encode(f'riot:{pw}'.encode()).decode(): s.send_response(401);s.end_headers();return
            if pw: r={'/lol-gameflow/v1/gameflow-phase':G['phase'],'/lol-gameflow/v1/session':{'map':{'id':G['map']},'gameData':{'playerChampionSelections':[{'summonerInternalName':'비밀이름'}]}},'/lol-champ-select/v1/session':G['session']}.get(s.path)
            elif G['live'] is not None: r={'/liveclientdata/gamestats':{'gameMode':'CLASSIC','mapNumber':G['livemap'],'gameTime':12.3},'/liveclientdata/playerlist':G['live'],'/liveclientdata/activeplayername':G['me']}.get(s.path)
            b=json.dumps(r).encode();s.send_response(200 if r is not None else 404);s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b)
        do_POST=do_PATCH=do_PUT=do_DELETE=do_GET
    h=http.server.ThreadingHTTPServer(('127.0.0.1',port),H);c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);c.load_cert_chain(TD+'fl.crt',TD+'fl.key');h.socket=c.wrap_socket(h.socket,server_side=True);threading.Thread(target=h.serve_forever,daemon=True).start();return h
def client(folder,port=8411,pw='pw123'):
    os.makedirs(folder,exist_ok=True);open(folder+'/lockfile','w').write(f'LeagueClient:1:{port}:{pw}:https');return mk(port,pw)
def live(port=8412): return mk(port,None)
K={'Jinx':222,'Thresh':412,'Ahri':103,'LeeSin':64,'Garen':86,'Caitlyn':51,'Lulu':117,'Zed':238,'Vi':254,'Darius':122,'MonkeyKing':62,'Fiddlesticks':9,'Senna':235}
def sel(my,foe,me=0,hover=0):
    P=['bottom','top','jungle','middle','utility']
    return {'localPlayerCellId':0,'myTeam':[{'cellId':i,'championId':K.get(c,0),'championPickIntent':hover if i==0 else 0,'assignedPosition':P[i],'gameName':'비밀이름','puuid':'xx'} for i,c in enumerate(my)],'theirTeam':[{'cellId':5+i,'championId':K.get(c,0),'assignedPosition':''} for i,c in enumerate(foe)]}
def pl(team,l): return [{'championName':'한글','rawChampionName':'game_character_displayname_'+c,'position':p,'team':team,'riotId':n,'riotIdGameName':n.split('#')[0],'summonerName':n,'items':[]} for c,p,n in l]
