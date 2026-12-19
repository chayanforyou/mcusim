"""Write the loadable segments of an ELF file as Intel HEX (stdout)."""
import struct
import sys

data = open(sys.argv[1], "rb").read()
phoff, = struct.unpack_from("<I", data, 28)
phentsize, phnum = struct.unpack_from("<HH", data, 42)
out = []
upper = None
for k in range(phnum):
    ptype, offset, _vaddr, paddr, filesz = struct.unpack_from("<IIIII", data, phoff + k * phentsize)
    if ptype != 1 or filesz == 0:
        continue
    seg = data[offset:offset + filesz]
    for i in range(0, len(seg), 16):
        addr = paddr + i
        if addr >> 16 != upper:
            upper = addr >> 16
            rec = bytes([2, 0, 0, 4, upper >> 8, upper & 255])
            out.append(":" + rec.hex().upper() + "%02X" % (-sum(rec) & 255))
        chunk = seg[i:i + 16]
        rec = bytes([len(chunk), (addr >> 8) & 255, addr & 255, 0]) + chunk
        out.append(":" + rec.hex().upper() + "%02X" % (-sum(rec) & 255))
out.append(":00000001FF")
print("\n".join(out))
