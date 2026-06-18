#!/usr/bin/env python3
"""Audio utilities for the POC:
  verify  - measure how well beatmap beats align to real audio onsets; also emit
            a click-track (music + a tick on every beat) so a human can confirm sync.
  riser   - mix noise risers that crescendo into each build-up + an impact "boom"
            on the drop, producing an enhanced track for the edit.

Usage:
  python3 scripts/make_audio.py verify <audio> <beatmap.json> <out_click.mp3>
  python3 scripts/make_audio.py riser  <audio> <beatmap.json> <out.mp3> <buildup_starts_csv> <impact_times_csv>
Requires ffmpeg, numpy, scipy.
"""
import sys, json, subprocess, numpy as np
from scipy.io import wavfile

FS = 44100

def decode(src):
    wav = "/tmp/_mk.wav"
    subprocess.run(["ffmpeg","-y","-i",src,"-ac","2","-ar",str(FS),wav],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    fs, x = wavfile.read(wav)
    x = x.astype(np.float64) / 32768.0
    if x.ndim == 1: x = np.column_stack([x, x])
    return x

def encode(x, out):
    x = np.clip(x, -1, 1)
    wav = "/tmp/_mkout.wav"
    wavfile.write(wav, FS, (x*32767).astype(np.int16))
    subprocess.run(["ffmpeg","-y","-i",wav,"-b:a","192k",out],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

def onset_env(mono):
    hop, win = 512, 1024
    n = 1 + (len(mono)-win)//hop
    w = np.hanning(win); env = np.zeros(n); prev=None
    for i in range(n):
        mag = np.abs(np.fft.rfft(mono[i*hop:i*hop+win]*w))
        if prev is not None:
            d = mag-prev; env[i]=d[d>0].sum()
        prev=mag
    return env, FS/hop

def verify(audio, beatmap, out):
    x = decode(audio); mono = x.mean(axis=1)
    beats = json.load(open(beatmap))["beats"]
    env, efps = onset_env(mono)
    # onset peak times (local maxima above a threshold)
    thr = env.mean() + env.std()
    peaks = [i/efps for i in range(1,len(env)-1) if env[i]>thr and env[i]>=env[i-1] and env[i]>env[i+1]]
    peaks = np.array(peaks)
    dists = [abs(peaks - b).min() for b in beats if len(peaks)]
    med = float(np.median(dists)) if dists else 9.9
    print(f"beats={len(beats)} onset_peaks={len(peaks)} median |beat-nearest onset| = {med*1000:.0f} ms "
          f"({'GOOD <60ms' if med<0.06 else 'LOOSE' if med<0.12 else 'POOR — detection likely off'})")
    # click track: 1kHz tick (8ms) on each beat
    click = np.zeros(len(mono))
    t = np.arange(int(0.008*FS)); tick = np.sin(2*np.pi*1000*t/FS)*np.exp(-t/ (0.003*FS))
    for b in beats:
        s=int(b*FS)
        if s+len(tick)<len(click): click[s:s+len(tick)] += tick*0.5
    mixed = x*0.8 + np.column_stack([click,click])
    encode(mixed, out); print("click track ->", out)

def riser(audio, beatmap, out, buildups, impacts):
    x = decode(audio); N=len(x)
    rng = np.random.default_rng(7)
    def add_riser(start, end):
        s,e=int(start*FS),int(end*FS); L=e-s
        if L<=0 or s>=N: return
        noise = rng.standard_normal(L)
        # rising amplitude (exp) + fade so it sweeps up into the drop
        env = (np.linspace(0,1,L))**2.2 * 0.5
        # crude "rising pitch": high-pass more over time via diff blend
        hp = np.diff(noise, prepend=noise[0])
        sweep = noise*(1-np.linspace(0,1,L)) + hp*np.linspace(0,1,L)
        seg = sweep*env
        x[s:min(e,N),0]+=seg[:min(e,N)-s]; x[s:min(e,N),1]+=seg[:min(e,N)-s]
    def add_impact(t):
        s=int(t*FS); L=int(0.9*FS)
        if s>=N: return
        tt=np.arange(L)
        boom = np.sin(2*np.pi*55*tt/FS)*np.exp(-tt/(0.18*FS))*0.7      # sub boom
        noise= rng.standard_normal(L)*np.exp(-tt/(0.05*FS))*0.4         # transient
        seg=boom+noise
        e=min(s+L,N); x[s:e,0]+=seg[:e-s]; x[s:e,1]+=seg[:e-s]
    for bs in buildups:
        b=float(bs); add_riser(b-0.0, b+5.4) if False else add_riser(b, b+5.4)
    for it in impacts: add_impact(float(it))
    encode(x, out); print("riser track ->", out, "| risers@", buildups, "| impacts@", impacts)

if __name__=="__main__":
    cmd=sys.argv[1]
    if cmd=="verify": verify(sys.argv[2],sys.argv[3],sys.argv[4])
    elif cmd=="riser":
        riser(sys.argv[2],sys.argv[3],sys.argv[4],
              sys.argv[5].split(","), sys.argv[6].split(","))
