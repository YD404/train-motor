import wave, numpy as np, json
def load(p):
    w=wave.open(p); n=w.getnframes(); sr=w.getframerate()
    return np.frombuffer(w.readframes(n),dtype=np.int16).astype(float)/32768, sr
def peaks(x,sr,t0,win=0.4):
    seg=x[int(t0*sr):int((t0+win)*sr)]
    if len(seg)<1000: return []
    seg=seg*np.hanning(len(seg))
    N=1<<17; S=np.abs(np.fft.rfft(seg,N)); f=np.fft.rfftfreq(N,1/sr)
    m=(f>60)&(f<9000); S=np.where(m,S,0)
    idx=np.argsort(S)[-400:][::-1]; out=[]
    for i in idx:
        if all(abs(f[i]-p[0])>45 for p in out):
            out.append((round(float(f[i])), round(float(20*np.log10(S[i]/S.max()+1e-12)),1)))
        if len(out)>=8: break
    return sorted(out)
for name in ['E231.wav','E231Deceleration.wav']:
    x,sr=load(name); print(f"\n== {name} dur={len(x)/sr:.1f}s peak={np.abs(x).max():.3f}")
    for t in np.arange(0,len(x)/sr-0.4,1.0):
        seg=x[int(t*sr):int((t+1)*sr)]
        print(f"{t:5.1f}s rms={np.sqrt((seg**2).mean()):.4f} {peaks(x,sr,t)}")
    # band energy in 3 segments
    for a,b in [(1,5),(8,12),(16,21)]:
        if b>len(x)/sr: continue
        seg=x[int(a*sr):int(b*sr)]*np.hanning(int((b-a)*sr))
        S=np.abs(np.fft.rfft(seg,1<<18))**2; f=np.fft.rfftfreq(1<<18,1/sr)
        bands=[(60,300),(300,800),(800,1600),(1600,3200),(3200,6400),(6400,12000)]
        tot=sum(S[(f>=lo)&(f<hi)].sum() for lo,hi in bands)
        print(f"band {a}-{b}s %:", [round(100*S[(f>=lo)&(f<hi)].sum()/tot,1) for lo,hi in bands])
    # envelope AM spectrum (modulation depth) mid segment
    seg=x[int(5*sr):int(15*sr)] if len(x)/sr>16 else x
    env=np.abs(seg); env=np.convolve(env,np.ones(480)/480,mode='same')
    env=env[4800:-4800]; env=env-env.mean()
    S=np.abs(np.fft.rfft(env*np.hanning(len(env)))); f=np.fft.rfftfreq(len(env),1/sr)
    m=(f>1)&(f<120); i=np.argmax(np.where(m,S,0))
    print(f"envelope AM peak {f[i]:.1f}Hz depth~{2*S[i]/len(env)/ (np.abs(seg).mean()+1e-9):.2f}")
