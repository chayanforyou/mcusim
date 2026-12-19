// MdbStep: single-step a program in the MPLAB X simulator (mdb) through the MDBCS
// Java API and log the start cycle and PC of every instruction, plus data memory
// dumps. Reference traces for the mcusim PIC models.
//
// Usage: MdbStep <config-file>; one directive per line ('#' = comment):
//   device <name>          e.g. PIC16F877A (required)
//   hex <path>             program image (required)
//   fosc <MHz>             oscillator frequency (default 4)
//   prop <key> <value>     tool property (e.g. uart1io.uartioenabled true)
//   pin <name> <0|1|volts> pin level before reset (repeatable)
//   scl <path>             SCL stimulus file
//   steps <n>              instructions to step
//   dump <n>               dump data memory 0..n-1 and W at the end
//   every <k>              ... and every k steps
// Output: "S <cycle> <pc>" per step, "D <step> <hex bytes...> W <w>" per dump.
import com.microchip.mplab.mdbcore.mdbcs.MdbcsDebugger;
import com.microchip.mplab.mdbcore.assemblies.Assembly;
import com.microchip.mplab.mdbcore.simulator.Simulator;
import com.microchip.mplab.mdbcore.simulator.ProcessorAPI;
import com.microchip.mplab.mdbcore.simulator.SimulatorDataStore.SimulatorDataStore;

import java.io.*;
import java.nio.file.*;
import java.util.*;

public class MdbStep {
    public static void main(String[] args) {
        try {
            run(args);
        } catch (Throwable e) {
            e.printStackTrace();
            System.exit(1);
        }
        System.exit(0);
    }

    static void run(String[] args) throws Exception {
        String device = null, hex = null, scl = null;
        String fosc = "4";
        long steps = 0, every = 0;
        int dump = 0;
        List<String[]> pins = new ArrayList<>();
        List<String[]> props = new ArrayList<>();
        for (String line : Files.readAllLines(Paths.get(args[0]))) {
            line = line.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] t = line.split("\\s+");
            switch (t[0]) {
                case "device": device = t[1]; break;
                case "hex": hex = line.substring(4).trim(); break;
                case "fosc": fosc = t[1]; break;
                case "pin": pins.add(new String[]{t[1], t[2]}); break;
                case "prop": props.add(new String[]{t[1], line.substring(line.indexOf(t[1]) + t[1].length()).trim()}); break;
                case "scl": scl = line.substring(4).trim(); break;
                case "steps": steps = Long.parseLong(t[1]); break;
                case "dump": dump = Integer.parseInt(t[1]); break;
                case "every": every = Long.parseLong(t[1]); break;
                default: throw new IllegalArgumentException("unknown directive: " + line);
            }
        }
        PrintStream out = new PrintStream(new BufferedOutputStream(System.out, 1 << 20), false);
        MdbcsDebugger d = new MdbcsDebugger(device, "SIM");
        d.connect();
        Assembly as = d.getToolAssembly();
        Properties tp = as.GetToolProperties();
        tp.setProperty("oscillator.frequency", fosc);
        tp.setProperty("oscillator.frequencyunit", "Mega");
        for (String[] p : props) tp.setProperty(p[0], p[1]);
        org.openide.util.Lookup.getDefault().lookup(com.microchip.mplab.mdbcore.assemblies.AssemblyFactory.class)
                .SetToolProperties(as, tp);
        d.program(hex);
        Simulator sim = as.getLookup().lookup(Simulator.class);
        SimulatorDataStore ds = sim.getDataStore();
        ProcessorAPI cpu = ds.getProcessorAPI();
        if (scl != null) d.attachSCL(scl);
        for (String[] p : pins) {
            if (p[1].equals("0") || p[1].equals("1")) d.getPin(p[0]).setValue(p[1].equals("1"));
            else d.getPin(p[0]).setVoltage(Double.parseDouble(p[1]));
        }
        d.reset();
        for (long i = 0; i < steps; i++) {
            if (dump > 0 && every > 0 && i % every == 0) dump(out, ds, i, dump);
            out.printf("S %d %x%n", cpu.getStopwatch(), cpu.getPC());
            d.stepInstr();
        }
        if (dump > 0) dump(out, ds, steps, dump);
        out.printf("E %d %x%n", cpu.getStopwatch(), cpu.getPC());
        out.flush();
    }

    static void dump(PrintStream out, SimulatorDataStore ds, long step, int n) {
        StringBuilder b = new StringBuilder("D " + step);
        for (int a = 0; a < n; a++) b.append(String.format(" %02x", ds.getFileMemory().ReadWord(a) & 0xFF));
        com.microchip.mplab.mdbcore.simulator.register.SFR w = null;
        for (String name : new String[]{"WREG", "W", "WREG0"}) {
            if (w == null) w = ds.getSFRSet().getSFR(name);
        }
        b.append(w == null ? " W ??" : String.format(" W %02x", w.read() & 0xFF));
        out.println(b);
    }
}
