"""Run the ips project's Python dsPIC model and print records in examples/dspicrun.rs --dump format."""
import sys
sys.path.insert(0, '/Users/chayan/Desktop/ips-firmware-reconstruct/simulation')
sys.path.insert(0, '/Users/chayan/Desktop/ips-firmware-reconstruct')
from dspic.sim import Simulator
from dspic.stimulus import DefaultStimulus

hexp, cycles = sys.argv[1], int(sys.argv[2])
st = DefaultStimulus()
for kv in sys.argv[3:]:
    k, v = kv.split('=')
    st.codes['AN' + k] = int(v)
print('codes', st.codes, file=sys.stderr)
sim = Simulator(hexp, st, trace_sfr=False, fast_forward=True)
sim.run(until=cycles)
for c, kind, name, v in sim.trace.records:
    if kind == 'pin' and not (c == 0 and v is None):
        print('pin %d %s %s' % (c, name, v))
    elif kind == 'int':
        print('int %d %d %x' % (c, v[0], v[1]))
    elif kind == 'eeprom':
        print('ee %d %s %x %x' % (c, name, v[0], v[1]))
for c, kind, name, v in sim.trace.records:
    if kind == 'pwm':
        T0, P, ptper, d1, d2, d3, ovd, pc1, dt, ptc, run = v
        print('pwm %d %d %d %d %d %d %d %x %x %x %x %d' % (c, T0, P, ptper, d1, d2, d3, ovd, pc1, dt, ptc, 1 if run else 0))
print('final %d %x' % (sim.cycle, sim.pc))
print('mem ' + ' '.join('%x' % sim.M[i] for i in range(0xA00 // 2)))
print('eeprom ' + ' '.join('%x' % w for w in sim.eeprom))
from dspic.pwmedges import edges
e = edges(sim, max(0, sim.cycle - 100000), sim.cycle)
for k, n in enumerate(('PWM1L', 'PWM1H', 'PWM2L', 'PWM2H', 'PWM3L', 'PWM3H')):
    print('edges %d %s' % (k, ' '.join('%d:%d' % (t, v) for t, v in e[n])))
print(sim.stats(), file=sys.stderr)
