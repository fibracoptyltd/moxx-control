# Speaks each entry of a list with a news voice, writes down the sounds that were really said, and scores them against the wanted sounds.
import sys, json, os, subprocess, urllib.request, numpy as np, torch
from transformers import AutoModelForCTC, AutoFeatureExtractor
from huggingface_hub import hf_hub_download
M = 'facebook/wav2vec2-xlsr-53-espeak-cv-ft'
fe = AutoFeatureExtractor.from_pretrained(M); net = AutoModelForCTC.from_pretrained(M).eval()
V = json.load(open(hf_hub_download(M, 'vocab.json'))); I = {i: t for t, i in V.items()}; BL = V['<pad>']
def ids(s):
    s = s.replace(' ', ''); o = []; i = 0
    while i < len(s):
        for n in (4, 3, 2, 1):
            if s[i:i+n] in V: o.append(V[s[i:i+n]]); i += n; break
        else: i += 1
    return o
def token():
    r = urllib.request.Request(os.environ['ACTIONS_ID_TOKEN_REQUEST_URL'] + '&audience=moxx-say-lab', headers={'Authorization': 'bearer ' + os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    return json.load(urllib.request.urlopen(r))['value']
def speak(items, voice, path):
    r = urllib.request.Request('https://ahbcixfknqgqvmauhnyo.supabase.co/functions/v1/moxx-say-lab', data=json.dumps({'oidc': token(), 'voice': voice, 'items': items}).encode(), headers={'Content-Type': 'application/json'})
    open(path, 'wb').write(urllib.request.urlopen(r, timeout=120).read())
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32)
def split(a):
    f = 160; e = np.array([np.sqrt((a[i:i+f]**2).mean()) for i in range(0, len(a)-f, f)]); on = e > 0.004; seg = []; s = None; q = 0
    for i, x in enumerate(on):
        if x: s = i if s is None else s; q = 0; last = i
        elif s is not None:
            q += 1
            if q > 55: seg.append((s, last)); s = None
    if s is not None: seg.append((s, last))
    seg = [x for x in seg if x[1]-x[0] > 8]
    return [a[max(0, (x-12)*f):(y+14)*f] for x, y in seg]
def score(lp, ref):
    t = ids(ref)
    if not t: return None
    return float(torch.nn.functional.ctc_loss(lp[:, None], torch.tensor([t]), [lp.shape[0]], [len(t)], blank=BL, reduction='sum', zero_infinity=True)) / len(t)
if sys.argv[1] == 'voices':  # one sample of every voice that can speak Afrikaans, scored against the dictionary
    import time
    os.makedirs('out', exist_ok=True); S = "Kouga Munisipaliteit berig dat die strand vandag besig is. Môre waai die wind uit die suidooste, met 'n kans op reën."; P = 'kəuxamynisipalitəitbərəxdatdistrantfandaxbiəsəxəsmɔrəvɑːidivəntœytdisœytuəstəmɛtəkɑːnsɔpriən'
    r = urllib.request.Request('https://ahbcixfknqgqvmauhnyo.supabase.co/functions/v1/moxx-say-lab', data=json.dumps({'oidc': token(), 'list': True}).encode(), headers={'Content-Type': 'application/json'})
    vs = json.load(urllib.request.urlopen(r)); print(len(vs)); out = []
    for v in vs:
        f = 'out/' + v['name'].replace(':', '_') + '.mp3'
        for t in range(3):
            try: a = speak([S], v['name'], f); break
            except Exception as e: err = str(e) + (e.read().decode()[:150] if hasattr(e, 'read') else ''); a = None; time.sleep(4 * t + 1)
        if a is None or len(a) < 8000: v['error'] = err if a is None else 'silent'; out.append(v); print(v); continue
        x = fe(a.copy(), sampling_rate=16000, return_tensors='pt').input_values
        with torch.no_grad(): lp = net(x).logits[0].log_softmax(-1)
        v['score'] = round(score(lp, P) + float(lp.max(-1).values.sum()) / len(ids(P)), 2); v['sec'] = round(len(a) / 16000, 1); out.append(v); print(v, flush=True)
    json.dump(out, open('out/result.json', 'w'), ensure_ascii=False, indent=0); sys.exit()
if sys.argv[1].startswith('speak-'):  # only speak a finished text with the Afrikaans news voice, for Wanro to hear. Nothing goes on air.
    os.makedirs('out', exist_ok=True)
    r = urllib.request.Request('https://ahbcixfknqgqvmauhnyo.supabase.co/functions/v1/moxx-say-lab', data=json.dumps({'oidc': token(), 'voice': 'af', 'gap': 500, 'items': json.load(open(f'supabase/lab/{sys.argv[1]}.json'))}).encode(), headers={'Content-Type': 'application/json'})
    open('out/speech.mp3', 'wb').write(urllib.request.urlopen(r, timeout=120).read()); sys.exit()
L = json.load(open(f'supabase/lab/{sys.argv[1]}.json')); os.makedirs('out', exist_ok=True); res = []
def run(batch, voice, n):
    a = speak([b['t'] for b in batch], voice, f'out/{voice}-{n}.mp3'); segs = split(a)
    if len(segs) != len(batch):
        if len(batch) == 1: segs = [a]
        else:
            h = len(batch)//2; run(batch[:h], voice, f'{n}a'); run(batch[h:], voice, f'{n}b'); return
    for b, s in zip(batch, segs):
        x = fe(s, sampling_rate=16000, return_tensors='pt').input_values
        with torch.no_grad(): lp = net(x).logits[0].log_softmax(-1)
        g = []; p = None
        for i in lp.argmax(-1).tolist():
            if i != p and i != BL: g.append(I[i])
            p = i
        best = -float(lp.max(-1).values.sum()) / max(1, len(ids(b.get('p', '')) or [1]))
        res.append({**b, 'v': voice, 'said': ' '.join(g), 'score': round((score(lp, b['p']) or 0) - best, 2) if b.get('p') else None})
    json.dump(res, open('out/result.json', 'w'), ensure_ascii=False, indent=0); print(voice, n, len(res), flush=True)
for voice in sorted({b['v'] for b in L}):
    X = [b for b in L if b['v'] == voice]
    for k in range(0, len(X), 25): run([{i: b[i] for i in b if i != 'v'} for b in X[k:k+25]], voice, k//25)
for r in res[:200]: print(r)
