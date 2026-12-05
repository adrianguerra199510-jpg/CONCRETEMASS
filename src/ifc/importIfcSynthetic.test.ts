import { describe, expect, it } from 'vitest';
import { importIfc, importIfcDetailed } from './importIfc';

/**
 * IFC2X3 sintético (escrito a mano; no proviene de ningún proyecto real): unidades mm, losa 6000×4000×1500 mm lejos del origen
 * (georreferencia 1000 m, 2000 m), 3 IfcReinforcingBar, material de concreto y Pset con 'Phase' = 3.
 */
const IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('sintetico.ifc','2026-01-01T00:00:00',('x'),('x'),'x','x','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPERSON($,'Demo',$,$,$,$,$,$);
#2=IFCORGANIZATION($,'X',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'0.1','X','X');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1700000000);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#9=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#10=IFCUNITASSIGNMENT((#6,#7,#8,#9));
#11=IFCCARTESIANPOINT((0.,0.,0.));
#12=IFCDIRECTION((0.,0.,1.));
#13=IFCDIRECTION((1.,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#11,#12,#13);
#15=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#14,$);
#16=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#15,$,.MODEL_VIEW.,$);
#17=IFCPROJECT('0aaaaaaaaaaaaaaaaaaaa1',#5,'P',$,$,$,$,(#15),#10);
#20=IFCLOCALPLACEMENT($,#14);
#21=IFCSITE('0aaaaaaaaaaaaaaaaaaaa2',#5,'S',$,$,#20,$,$,.ELEMENT.,$,$,$,$,$);
#22=IFCLOCALPLACEMENT(#20,#14);
#23=IFCBUILDING('0aaaaaaaaaaaaaaaaaaaa3',#5,'E',$,$,#22,$,$,.ELEMENT.,$,$,$);
#26=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa5',#5,$,$,#17,(#21));
#27=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa6',#5,$,$,#21,(#23));
#30=IFCCARTESIANPOINT((3000.,2000.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,'Losa',#31,6000.,4000.);
#33=IFCEXTRUDEDAREASOLID(#32,#14,#12,1500.);
#34=IFCSHAPEREPRESENTATION(#16,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#40=IFCCARTESIANPOINT((1000000.,2000000.,0.));
#41=IFCAXIS2PLACEMENT3D(#40,#12,#13);
#42=IFCLOCALPLACEMENT(#22,#41);
#43=IFCSLAB('0aaaaaaaaaaaaaaaaaaaa7',#5,'LOSA',$,$,#42,#35,'L1',.FLOOR.);
#44=IFCMATERIAL('CONCRETE/3500');
#45=IFCMATERIAL('A706-60s');
#46=IFCPROPERTYSINGLEVALUE('Phase',$,IFCINTEGER(3),$);
#47=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaa8',#5,'Tekla Common',$,(#46));
#48=IFCRELDEFINESBYPROPERTIES('0aaaaaaaaaaaaaaaaaaaa9',#5,$,$,(#43),#47);
#49=IFCRELASSOCIATESMATERIAL('0aaaaaaaaaaaaaaaaaaaaA',#5,$,$,(#43),#44);
/* barra: círculo Ø20 mm, 5000 mm de largo, dentro de la losa */
#50=IFCCARTESIANPOINT((0.,0.));
#51=IFCAXIS2PLACEMENT2D(#50,$);
#52=IFCCIRCLEPROFILEDEF(.AREA.,'B',#51,10.);
#53=IFCEXTRUDEDAREASOLID(#52,#14,#12,5000.);
#54=IFCSHAPEREPRESENTATION(#16,'Body','SweptSolid',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#60=IFCCARTESIANPOINT((1000500.,2000500.,300.));
#61=IFCDIRECTION((1.,0.,0.));
#62=IFCDIRECTION((0.,0.,1.));
#63=IFCAXIS2PLACEMENT3D(#60,#61,#62);
#64=IFCLOCALPLACEMENT(#22,#63);
#65=IFCREINFORCINGBAR('0aaaaaaaaaaaaaaaaaaaaB',#5,'B1',$,$,#64,#55,$,'A706',20.,314.,5000.,.MAIN.,.PLAIN.);
#66=IFCCARTESIANPOINT((1000500.,2001500.,300.));
#67=IFCAXIS2PLACEMENT3D(#66,#61,#62);
#68=IFCLOCALPLACEMENT(#22,#67);
#69=IFCREINFORCINGBAR('0aaaaaaaaaaaaaaaaaaaaC',#5,'B2',$,$,#68,#55,$,'A706',20.,314.,5000.,.MAIN.,.PLAIN.);
#70=IFCCARTESIANPOINT((1000500.,2003000.,300.));
#71=IFCAXIS2PLACEMENT3D(#70,#61,#62);
#72=IFCLOCALPLACEMENT(#22,#71);
#73=IFCREINFORCINGBAR('0aaaaaaaaaaaaaaaaaaaaD',#5,'B3',$,$,#72,#55,$,'A706',20.,314.,5000.,.MAIN.,.PLAIN.);
#74=IFCRELASSOCIATESMATERIAL('0aaaaaaaaaaaaaaaaaaaaE',#5,$,$,(#65,#69,#73),#45);
ENDSEC;
END-ISO-10303-21;
`;
const enc = new TextEncoder().encode(IFC);
const wasm = process.cwd() + '/node_modules/web-ifc/';

describe('importIfcDetailed (IFC sintético, mm, georreferenciado, con refuerzo)', () => {
  it('ignora las barras, convierte mm → m, traslada al origen y reporta fase y material', async () => {
    const r = await importIfcDetailed(enc, wasm, { rebar: true });
    expect(r.bodies.map((b) => b.name)).toEqual(['LOSA']); // las barras no son cuerpos
    expect(r.ignored).toEqual({ IFCREINFORCINGBAR: 3 });
    const b = r.bodies[0];
    expect(b.selected).toBe(true);
    const d = [0, 1, 2].map((i) => b.bbox.max[i] - b.bbox.min[i]);
    expect(d[0]).toBeCloseTo(6, 3);
    expect(d[1]).toBeCloseTo(4, 3);
    expect(d[2]).toBeCloseTo(1.5, 3);
    // georreferencia: la losa estaba en (1000, 2000) m y queda en el origen; el desplazamiento se conserva
    expect(b.bbox.min.every((v) => Math.abs(v) < 1e-3)).toBe(true);
    expect(r.offset[0]).toBeCloseTo(1000, 3);
    expect(r.offset[1]).toBeCloseTo(2000, 3);
    expect(r.phases[b.id]).toBe('3');
    expect(r.materials[b.id]).toBe('CONCRETE/3500');
    // las barras (en el mismo sistema trasladado) quedan dentro de la losa
    const t = r.rebarTriangles!;
    expect(t.length).toBeGreaterThan(0);
    for (let i = 0; i < t.length; i += 3) {
      expect(t[i]).toBeGreaterThan(-0.01);
      expect(t[i]).toBeLessThan(6.01);
    }
    // sin opts.rebar no se acumula la geometría de las barras
    expect((await importIfcDetailed(enc, wasm)).rebarTriangles).toBeUndefined();
    expect((await importIfc(enc, wasm)).length).toBe(1);
  });
});
