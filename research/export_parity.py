"""Writes test/fixtures/temp_parity.json: feature rows and the Python model pmf, for the TS parity test."""
import json, os, random, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import fit_temp as ft
params = json.load(open(ft.OUT))
random.seed(7)
out = []
for kind in ('high', 'low'):
    rs = ft.rows(kind)
    for r in random.sample(rs, 25):
        L = ft.bucket(r['h_to_end'])
        dtab = params[kind]['delta']
        ks = np.arange(r['y'] - 6, r['y'] + 7)
        P = ft.pmf(r, params[kind]['by_lead'][L], dtab, ks)
        allk = np.arange(r['y'] - 60, r['y'] + 61); Z = ft.pmf(r, params[kind]['by_lead'][L], dtab, allk).sum()
        s = 1 if kind == 'high' else -1
        out.append({'kind': kind, 'f': {k: r[k] for k in ('h_to_end', 'has_r', 'fh', 'dtx', 'dp', 'sd', 'm0', 'osrc')},
                    'values': [int(s * k) for k in ks], 'p': [float(x / Z) for x in P]})
json.dump(out, open(os.path.join(os.path.dirname(__file__), '..', 'test', 'fixtures', 'temp_parity.json'), 'w'))
print(len(out))
