# Verdict

App script bytes exclude `static.cloudflareinsights.com` on both sides; the excluded bytes are the Third-party script bytes column.

The committed baseline host-filtered re-extraction is covered by a regression test reproducing every bytesScript median byte for byte.

Every scored cell must pass. Narrow timing misses remain FAIL; re-collect once with 9 runs, then use the final medians.

| form factor | page / flow | metric | before | after | delta | result |
|---|---|---|---|---|---|---|
| desktop | /experience | FCP ms | 670.1955 | 460 | -210.19550000000004 | PASS |
| desktop | /experience | LCP ms | 981.864 | 540 | -441.86400000000003 | PASS |
| desktop | /experience | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /experience | CLS | 0 | 0 | 0 | PASS |
| desktop | /experience | App script bytes | 141921 | 94666 | -47255 | PASS |
| desktop | /experience | TTFB ms | 105.034 | 29.180000000000007 | -75.854 | REPORTED |
| desktop | /experience | SI ms | 706.198926746129 | 460 | -246.19892674612902 | REPORTED |
| desktop | /experience | TTI ms | 981.864 | 540 | -441.86400000000003 | REPORTED |
| desktop | /experience | Lighthouse score | 0.99 | 1 | 0.010000000000000009 | REPORTED |
| desktop | /experience | Total bytes | 224853 | 156652 | -68201 | REPORTED |
| desktop | /experience | Document bytes | 1264 | 1168 | -96 | REPORTED |
| desktop | /experience | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| desktop | / | FCP ms | 677.9205000000001 | 460 | -217.92050000000006 | PASS |
| desktop | / | LCP ms | 987.0135000000001 | 540 | -447.01350000000014 | PASS |
| desktop | / | TBT ms | 0 | 0 | 0 | PASS |
| desktop | / | CLS | 0 | 0 | 0 | PASS |
| desktop | / | App script bytes | 140093 | 94664 | -45429 | PASS |
| desktop | / | TTFB ms | 100.53 | 25.014999999999993 | -75.51500000000001 | REPORTED |
| desktop | / | SI ms | 695.7191963131382 | 460 | -235.71919631313824 | REPORTED |
| desktop | / | TTI ms | 987.0135000000002 | 540 | -447.01350000000025 | REPORTED |
| desktop | / | Lighthouse score | 0.99 | 1 | 0.010000000000000009 | REPORTED |
| desktop | / | Total bytes | 222970 | 155867 | -67103 | REPORTED |
| desktop | / | Document bytes | 1263 | 1165 | -98 | REPORTED |
| desktop | / | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| desktop | /resume | FCP ms | 631.973 | 460 | -171.97299999999996 | PASS |
| desktop | /resume | LCP ms | 1068.595 | 540 | -528.595 | PASS |
| desktop | /resume | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /resume | CLS | 0.00102743133992937 | 0 | -0.00102743133992937 | PASS |
| desktop | /resume | App script bytes | 412240 | 94662 | -317578 | PASS |
| desktop | /resume | TTFB ms | 95.82800000000002 | 27.723000000000006 | -68.10500000000002 | REPORTED |
| desktop | /resume | SI ms | 692.7754783698781 | 460 | -232.7754783698781 | REPORTED |
| desktop | /resume | TTI ms | 1068.8950000000002 | 540 | -528.8950000000002 | REPORTED |
| desktop | /resume | Lighthouse score | 0.98 | 1 | 0.020000000000000018 | REPORTED |
| desktop | /resume | Total bytes | 495117 | 156664 | -338453 | REPORTED |
| desktop | /resume | Document bytes | 1263 | 1165 | -98 | REPORTED |
| desktop | /resume | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| desktop | /summary | FCP ms | 649.9025000000001 | 460 | -189.90250000000015 | PASS |
| desktop | /summary | LCP ms | 958.2425000000002 | 540 | -418.2425000000002 | PASS |
| desktop | /summary | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /summary | CLS | 0 | 0 | 0 | PASS |
| desktop | /summary | App script bytes | 139407 | 94667 | -44740 | PASS |
| desktop | /summary | TTFB ms | 98.83800000000001 | 25.195999999999998 | -73.64200000000001 | REPORTED |
| desktop | /summary | SI ms | 649.9025000000001 | 460 | -189.90250000000015 | REPORTED |
| desktop | /summary | TTI ms | 958.2425000000002 | 540 | -418.2425000000002 | REPORTED |
| desktop | /summary | Lighthouse score | 0.99 | 1 | 0.010000000000000009 | REPORTED |
| desktop | /summary | Total bytes | 222281 | 156657 | -65624 | REPORTED |
| desktop | /summary | Document bytes | 1264 | 1165 | -99 | REPORTED |
| desktop | /summary | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| mobile | /experience | FCP ms | 1788.5839999999998 | 1710 | -78.58399999999983 | PASS |
| mobile | /experience | LCP ms | 2995.3135 | 2010 | -985.3135000000002 | PASS |
| mobile | /experience | TBT ms | 0 | 0 | 0 | PASS |
| mobile | /experience | CLS | 0 | 0 | 0 | PASS |
| mobile | /experience | App script bytes | 142089 | 94667 | -47422 | PASS |
| mobile | /experience | TTFB ms | 119.94 | 30.696000000000005 | -89.244 | REPORTED |
| mobile | /experience | SI ms | 1861.9091237027571 | 1710 | -151.90912370275714 | REPORTED |
| mobile | /experience | TTI ms | 2995.3135 | 2010 | -985.3135000000002 | REPORTED |
| mobile | /experience | Lighthouse score | 0.94 | 0.98 | 0.040000000000000036 | REPORTED |
| mobile | /experience | Total bytes | 225048 | 156667 | -68381 | REPORTED |
| mobile | /experience | Document bytes | 1271 | 1167 | -104 | REPORTED |
| mobile | /experience | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| mobile | / | FCP ms | 2862.914 | 1710 | -1152.9140000000002 | PASS |
| mobile | / | LCP ms | 2881.534999999999 | 2010 | -871.534999999999 | PASS |
| mobile | / | TBT ms | 0 | 0 | 0 | PASS |
| mobile | / | CLS | 0 | 0 | 0 | PASS |
| mobile | / | App script bytes | 140090 | 94661 | -45429 | PASS |
| mobile | / | TTFB ms | 120.149 | 38.716 | -81.43299999999999 | REPORTED |
| mobile | / | SI ms | 3043.5212000123497 | 1710 | -1333.5212000123497 | REPORTED |
| mobile | / | TTI ms | 2881.534999999999 | 2010 | -871.534999999999 | REPORTED |
| mobile | / | Lighthouse score | 0.9 | 0.98 | 0.07999999999999996 | REPORTED |
| mobile | / | Total bytes | 223030 | 155851 | -67179 | REPORTED |
| mobile | / | Document bytes | 1264 | 1167 | -97 | REPORTED |
| mobile | / | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| mobile | /resume | FCP ms | 1759.5949999999998 | 1710 | -49.5949999999998 | PASS |
| mobile | /resume | LCP ms | 4363.684 | 2010 | -2353.684 | PASS |
| mobile | /resume | TBT ms | 0 | 0 | 0 | PASS |
| mobile | /resume | CLS | 0.003213880357894079 | 0 | -0.003213880357894079 | PASS |
| mobile | /resume | App script bytes | 412297 | 94665 | -317632 | PASS |
| mobile | /resume | TTFB ms | 100.945 | 24.824999999999996 | -76.12 | REPORTED |
| mobile | /resume | SI ms | 2429.94638429098 | 1710 | -719.94638429098 | REPORTED |
| mobile | /resume | TTI ms | 4364.984 | 2010 | -2354.9840000000004 | REPORTED |
| mobile | /resume | Lighthouse score | 0.84 | 0.98 | 0.14 | REPORTED |
| mobile | /resume | Total bytes | 495221 | 156662 | -338559 | REPORTED |
| mobile | /resume | Document bytes | 1264 | 1166 | -98 | REPORTED |
| mobile | /resume | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| mobile | /summary | FCP ms | 1780.7205 | 1710 | -70.7204999999999 | PASS |
| mobile | /summary | LCP ms | 2868.2404999999994 | 2010 | -858.2404999999994 | PASS |
| mobile | /summary | TBT ms | 0 | 0 | 0 | PASS |
| mobile | /summary | CLS | 0 | 0 | 0 | PASS |
| mobile | /summary | App script bytes | 139435 | 94668 | -44767 | PASS |
| mobile | /summary | TTFB ms | 98.59499999999998 | 29.702000000000005 | -68.89299999999997 | REPORTED |
| mobile | /summary | SI ms | 1780.7205 | 1710 | -70.7204999999999 | REPORTED |
| mobile | /summary | TTI ms | 2868.2405 | 2010 | -858.2404999999999 | REPORTED |
| mobile | /summary | Lighthouse score | 0.94 | 0.98 | 0.040000000000000036 | REPORTED |
| mobile | /summary | Total bytes | 222243 | 156636 | -65607 | REPORTED |
| mobile | /summary | Document bytes | 1263 | 1169 | -94 | REPORTED |
| mobile | /summary | Third-party script bytes | 0 | 0 | 0 | REPORTED |
| desktop | /summary seeded, ai=mock | FCP ms | 574.3157 | 453.4594 | -120.85629999999998 | PASS |
| desktop | /summary seeded, ai=mock | LCP ms | 836.3922500000001 | 611.1890999999999 | -225.20315000000016 | PASS |
| desktop | /summary seeded, ai=mock | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /summary seeded, ai=mock | CLS | 0 | 0.00001938008930916732 | 0.00001938008930916732 | PASS |
| desktop | /summary seeded, ai=mock | Lighthouse score | 0.99 | 1 | 0.010000000000000009 | REPORTED |
| desktop | /summary seeded, ai=mock | SI ms | 716.8577134102218 | 453.4594 | -263.39831341022176 | REPORTED |
| desktop | /resume seeded (warm: storage not reset) | FCP ms | 252.92299515991212 | 365.8233 | 112.9003048400879 | FAIL (final timing miss; no further re-run) |
| desktop | /resume seeded (warm: storage not reset) | LCP ms | 489.53582548217776 | 369.8222 | -119.71362548217775 | PASS |
| desktop | /resume seeded (warm: storage not reset) | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /resume seeded (warm: storage not reset) | CLS | 0.0444654583661676 | 0 | -0.0444654583661676 | PASS |
| desktop | /resume seeded (warm: storage not reset) | Lighthouse score | 1 | 1 | 0 | REPORTED |
| desktop | /resume seeded (warm: storage not reset) | SI ms | 478.84083183139074 | 365.8233 | -113.01753183139073 | REPORTED |
| desktop | /resume typing in Lexical editor | Editor INP ms | 26.569 | 25.372 | -1.1969999999999992 | PASS |
| desktop | /resume typing in Lexical editor | TBT ms | 0 | 0 | 0 | PASS |
| desktop | /resume typing in Lexical editor | CLS | 0 | 0.008314888363540844 | 0.008314888363540844 | PASS |
| desktop | /resume typing in Lexical editor | Lighthouse score | 1 | 1 | 0 | REPORTED |
| mobile | /summary seeded, ai=mock | FCP ms | 1630.0056 | 1701.7679 | 71.7623000000001 | PASS |
| mobile | /summary seeded, ai=mock | LCP ms | 3155.9260999999997 | 2224.6518499999997 | -931.2742499999999 | PASS |
| mobile | /summary seeded, ai=mock | TBT ms | 0 | 0 | 0 | PASS |
| mobile | /summary seeded, ai=mock | CLS | 0.24494539781881974 | 0.0001189746068104432 | -0.2448264232120093 | PASS |
| mobile | /summary seeded, ai=mock | Lighthouse score | 0.79 | 0.98 | 0.18999999999999995 | REPORTED |
| mobile | /summary seeded, ai=mock | SI ms | 1630.0056 | 1701.7679 | 71.7623000000001 | REPORTED |
| mobile | /resume seeded (warm: storage not reset) | FCP ms | 804.6169 | 1256.8727 | 452.2557999999999 | FAIL |
| mobile | /resume seeded (warm: storage not reset) | LCP ms | 2180.6169 | 1256.8727 | -923.7442000000001 | PASS |
| mobile | /resume seeded (warm: storage not reset) | TBT ms | 56 | 0 | -56 | PASS |
| mobile | /resume seeded (warm: storage not reset) | CLS | 0.1481799289662721 | 0 | -0.1481799289662721 | PASS |
| mobile | /resume seeded (warm: storage not reset) | Lighthouse score | 0.93 | 1 | 0.06999999999999995 | REPORTED |
| mobile | /resume seeded (warm: storage not reset) | SI ms | 1138.606264830817 | 1256.8727 | 118.26643516918284 | REPORTED |
| mobile | /resume typing in Lexical editor | Editor INP ms | 21.161 | 21.981 | 0.8200000000000003 | PASS |
| mobile | /resume typing in Lexical editor | TBT ms | 0 | 0 | 0 | PASS |
| mobile | /resume typing in Lexical editor | CLS | 0.01272743407439333 | 0.0001189746068104432 | -0.012608459467582886 | PASS |
| mobile | /resume typing in Lexical editor | Lighthouse score | 1 | 1 | 0 | REPORTED |
| API | POST /api/summaries | Stubbed API p50 ms | 3 | 6 | 3 | PASS |
| API | POST /api/summaries | api.live | 5510 | unavailable | unavailable | REPORTED |

## Reported-only appendix

### bundle

Before:
```json
{
  "js": {
    "bytes": 1801481,
    "gzipBytes": 543286
  },
  "css": {
    "bytes": 26231,
    "gzipBytes": 5751
  },
  "fileCount": 72
}
```
After:
```json
{
  "fileCount": 8,
  "js": {
    "bytes": 1483536,
    "gzipBytes": 441145
  },
  "css": {
    "bytes": 30890,
    "gzipBytes": 6632
  }
}
```

### workerBundle

Before:
```json
"unavailable"
```
After:
```json
"unavailable"
```

### fieldData

Before:
```json
"unavailable"
```
After:
```json
"unavailable"
```

Overall: FAIL
