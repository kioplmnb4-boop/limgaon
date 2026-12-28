# 시험용 가짜 롤: 클라이언트(lockfile, https)와 게임 중 주소를 흉내 낸다. 포트와 응답은 G를 바꿔 조절
import http.server,ssl,threading,json,base64,subprocess,os,tempfile
TD=tempfile.gettempdir().replace('\\','/')+'/'
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',TD+'fl.key','-out',TD+'fl.crt','-days','2','-subj','/CN=rclient'],capture_output=True,env={**os.environ,'MSYS_NO_PATHCONV':'1','MSYS2_ARG_CONV_EXCL':'*'})
G={'phase':'None','session':None,'map':11,'live':None,'me':'나야#KR1','livemap':11,'hits':[],'pages':[{'id':1,'name':'내 룬','primaryStyleId':8000,'subStyleId':8200,'selectedPerkIds':[8005,9111,9104,8014,8233,8236,5005,5008,5001],'isDeletable':True,'isEditable':True,'isValid':True},{'id':50,'name':'기본','primaryStyleId':8100,'subStyleId':8200,'selectedPerkIds':[],'isDeletable':False,'isEditable':False,'isValid':True}],'cur':1,'owned':3,'pid':100,'bad':False}
def perks(m,path,b):
    """룬 페이지 흉내: 만들기, 지우기, 고르기, 빈자리"""
    P=G['pages']
    if path=='/lol-perks/v1/pages' and m=='GET': return 200,P
    if path=='/lol-perks/v1/currentpage' and m=='GET': return 200,next((x for x in P if x['id']==G['cur']),P[0] if P else None)
    if path=='/lol-perks/v1/currentpage' and m=='PUT': G['cur']=b;return 204,None
    if path=='/lol-perks/v1/inventory': n=sum(x['isDeletable'] for x in P);return 200,{'ownedPageCount':G['owned'],'customPageCount':n,'canAddCustomPage':n<G['owned']}
    if path=='/lol-perks/v1/pages' and m=='POST':
        if G['bad'] or sum(x['isDeletable'] for x in P)>=G['owned']: return 400,{'message':'Max pages reached'}
        G['pid']+=1;x={**b,'id':G['pid'],'isDeletable':True,'isEditable':True,'isValid':True};P.append(x);G['cur']=x['id'];return 200,x
    if path.startswith('/lol-perks/v1/pages/') and m=='DELETE': i=int(path.rsplit('/',1)[1]);P[:]=[x for x in P if x['id']!=i];return 204,None
    if path=='/lol-champ-select/v1/session/my-selection' and m=='PATCH': G['session']['myTeam'][0].update(b);return 204,None
    return 404,None
def mk(port,pw):
    class H(http.server.BaseHTTPRequestHandler):
        def log_message(s,*a):pass
        def do_GET(s):
            n=int(s.headers.get('Content-Length') or 0);bd=json.loads(s.rfile.read(n)) if n else None;G['hits'].append((port,s.command,s.path));r=None
            if pw and s.headers.get('Authorization')!='Basic '+base64.b64encode(f'riot:{pw}'.encode()).decode(): s.send_response(401);s.end_headers();return
            if pw and ('/lol-perks/' in s.path or s.path.endswith('/my-selection')):
                c,r=perks(s.command,s.path,bd);b=b'' if r is None else json.dumps(r).encode();s.send_response(c);s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b);return
            if pw: r={'/lol-gameflow/v1/gameflow-phase':G['phase'],'/lol-gameflow/v1/session':{'map':{'id':G['map']},'gameData':{'playerChampionSelections':[{'summonerInternalName':'비밀이름'}]}},'/lol-champ-select/v1/session':G['session']}.get(s.path)
            elif G['live'] is not None: r={'/liveclientdata/gamestats':{'gameMode':'CLASSIC','mapNumber':G['livemap'],'gameTime':12.3},'/liveclientdata/playerlist':G['live'],'/liveclientdata/activeplayername':G['me']}.get(s.path)
            b=json.dumps(r).encode();s.send_response(200 if r is not None else 404);s.send_header('Content-Length',str(len(b)));s.end_headers();s.wfile.write(b)
        do_POST=do_PATCH=do_PUT=do_DELETE=do_GET
    h=http.server.ThreadingHTTPServer(('127.0.0.1',port),H);c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);c.load_cert_chain(TD+'fl.crt',TD+'fl.key');h.socket=c.wrap_socket(h.socket,server_side=True);threading.Thread(target=h.serve_forever,daemon=True).start();return h
def client(folder,port=8411,pw='pw123'):
    os.makedirs(folder,exist_ok=True);open(folder+'/lockfile','w').write(f'LeagueClient:1:{port}:{pw}:https');return mk(port,pw)
def live(port=8412): return mk(port,None)
K={'Jinx':222,'Thresh':412,'Ahri':103,'LeeSin':64,'Garen':86,'Caitlyn':51,'Lulu':117,'Zed':238,'Vi':254,'Darius':122,'MonkeyKing':62,'Fiddlesticks':9,'Senna':235}
def sel(my,foe,me=0,hover=0,lock=False,sp=(4,7),pos=None):
    P=pos or ['bottom','top','jungle','middle','utility']
    return {'localPlayerCellId':0,'actions':[[{'actorCellId':0,'type':'ban','completed':True,'championId':1}],[{'actorCellId':0,'type':'pick','completed':lock,'championId':K.get(my[0],0)}]],'myTeam':[{'cellId':i,'championId':K.get(c,0),'championPickIntent':hover if i==0 else 0,'assignedPosition':P[i],'gameName':'비밀이름','puuid':'xx','spell1Id':sp[0],'spell2Id':sp[1]} for i,c in enumerate(my)],'theirTeam':[{'cellId':5+i,'championId':K.get(c,0),'assignedPosition':''} for i,c in enumerate(foe)]}
def pl(team,l): return [{'championName':'한글','rawChampionName':'game_character_displayname_'+c,'position':p,'team':team,'riotId':n,'riotIdGameName':n.split('#')[0],'summonerName':n,'items':[]} for c,p,n in l]
