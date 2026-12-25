import cv2,numpy as np,time
N=7680;T=1920;O=32;t0=time.time()
rows=[]
def ramp(n0,n1,first,last):
    w=np.ones(n1-n0,np.float32); r=(np.arange(2*O,dtype=np.float32)+.5)/(2*O)
    if not first:w[:2*O]=r
    if not last:w[-2*O:]=r[::-1]
    return w
full=np.zeros((N,N,3),np.uint16)
acc=None
buf=np.zeros((T+2*O,N,3),np.float32); carry=None
for r in range(4):
    y0,y1=max(0,r*T-O),min(N,(r+1)*T+O); row=np.zeros((y1-y0,N,3),np.float32)
    for c in range(4):
        x0,x1=max(0,c*T-O),min(N,(c+1)*T+O)
        im=cv2.imread(f'tiles/t_{r*4+c:02d}.png',cv2.IMREAD_UNCHANGED)[:,:,:3]
        assert im.shape[:2]==(y1-y0,x1-x0) and im.dtype==np.uint16,(im.shape,im.dtype)
        row[:,x0:x1]+=im*ramp(x0,x1,c==0,c==3)[None,:,None]
    row*=ramp(y0,y1,r==0,r==3)[:,None,None]
    if carry is not None: row[:2*O]+=carry
    end=y1-y0 if r==3 else y1-y0-2*O
    full[y0:y0+end]=np.clip(row[:end]+.5,0,65535).astype(np.uint16)
    carry=row[-2*O:].copy()
    if r: pass
# soft glow, worked out small, laid over the untouched sharp picture
s=cv2.resize(full,(960,960),interpolation=cv2.INTER_AREA).astype(np.float32)/65535
h=np.clip(s-.6,0,1)*1.5
b=sum(cv2.GaussianBlur(h,(0,0),g)*w for g,w in((3.84,.12),(15.4,.10),(41,.10)))
b=np.clip(b,0,1); out=np.zeros((N,N,3),np.uint8); rng=np.random.default_rng(1)
B=cv2.resize(b,(N,N),interpolation=cv2.INTER_CUBIC)
for y in range(0,N,480):
    a=full[y:y+480].astype(np.float32)/65535
    o=1-(1-a)*(1-np.clip(B[y:y+480],0,1))
    out[y:y+480]=np.clip(o*255+.5,0,255).astype(np.uint8)
cv2.imwrite('MOXX Radio neon frame logo 8K.png',out,[cv2.IMWRITE_PNG_COMPRESSION,9])
cv2.imwrite('MOXX Radio neon frame logo 8K.jpg',out,[cv2.IMWRITE_JPEG_QUALITY,95])
