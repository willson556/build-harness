"""Golden answers for the CAN database viewer's parser (app/public/js/dbc-parse.js, js/can-formats.js), made with cantools.

Not run by the tests: they read golden.json, which this writes. Re-run it only when the fixtures change:
    uv venv /tmp/can-oracle && VIRTUAL_ENV=/tmp/can-oracle uv pip install cantools==45.3.1
    /tmp/can-oracle/bin/python -I app/test/fixtures/can/oracle.py
The sample files (except the generated ones) come from cantools' own tests (MIT, LICENSE-cantools beside them).
For each file: the nodes, every message and signal as cantools reads them (start bits in DBC numbering: Intel = the LSB,
Motorola = the MSB in the sawtooth numbering), and a few frames with their raw and scaled values, for the decode check.
"""
import json, os, random, sys
import cantools

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = sorted(f for f in os.listdir(HERE) if f.rsplit('.', 1)[-1] in ('dbc', 'kcd', 'sym', 'arxml') and not f.startswith('gen-'))


def num(v):
    if v is None:
        return None
    if isinstance(v, float) and (v != v or v in (float('inf'), float('-inf'))):
        return str(v)  # JSON has no NaN or infinity
    if isinstance(v, float) and v.is_integer() and abs(v) < 2 ** 53:
        return int(v)
    return v


def text(v):
    if v is None:
        return None
    if isinstance(v, dict):  # ARXML: per language
        return next(iter(v.values()), None)
    return str(v)


def sig_out(s):
    return {
        'name': s.name, 'start': s.start, 'len': s.length, 'order': 'le' if s.byte_order == 'little_endian' else 'be',
        'signed': bool(s.is_signed), 'float': bool(s.is_float), 'factor': num(s.scale), 'offset': num(s.offset),
        'min': num(s.minimum), 'max': num(s.maximum), 'unit': s.unit or '', 'receivers': list(s.receivers),
        'multiplexor': bool(s.is_multiplexer), 'muxIds': s.multiplexer_ids, 'muxSignal': s.multiplexer_signal,
        'values': {str(int(k)): str(v) for k, v in (s.choices or {}).items()}, 'comment': text(s.comments if hasattr(s, 'comments') and s.comments else s.comment),
    }


def frames(m, rnd):
    out = []
    cands = [bytes(m.length), bytes([0xFF] * m.length)] + [bytes(rnd.randrange(256) for _ in range(m.length)) for _ in range(30)]
    for data in cands:
        if len(out) >= 4:
            break
        try:
            raw = m.decode(data, decode_choices=False, scaling=False, allow_truncated=False)
            phys = m.decode(data, decode_choices=False, scaling=True, allow_truncated=False)
        except Exception:
            continue
        out.append({'hex': data.hex(), 'raw': {k: num(v) for k, v in raw.items()}, 'phys': {k: num(v) for k, v in phys.items()}})
    return out


def main():
    gold = {}
    for f in FILES:
        rnd = random.Random(f)
        try:
            db = cantools.database.load_file(os.path.join(HERE, f), strict=False)
        except Exception as e:
            gold[f] = {'error': str(e)[:200]}
            continue
        msgs = []
        for m in db.messages:
            msgs.append({
                'name': m.name, 'id': m.frame_id, 'ext': bool(m.is_extended_frame), 'fd': bool(m.is_fd), 'dlc': m.length,
                'senders': list(m.senders), 'cycle': m.cycle_time, 'comment': text(m.comments if hasattr(m, 'comments') and m.comments else m.comment),
                'signals': [sig_out(s) for s in m.signals], 'frames': frames(m, rnd),
            })
        gold[f] = {'nodes': [n.name for n in db.nodes], 'version': db.version, 'messages': msgs}
    with open(os.path.join(HERE, 'golden.json'), 'w') as fh:
        json.dump(gold, fh, indent=0, sort_keys=True, allow_nan=False)
        fh.write('\n')
    print(len(gold), 'files,', sum(len(g.get('messages', [])) for g in gold.values()), 'messages,', sum(1 for g in gold.values() if 'error' in g), 'unreadable')


main()
