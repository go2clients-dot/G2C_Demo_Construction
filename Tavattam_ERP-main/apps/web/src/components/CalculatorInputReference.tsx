import type { ComponentType, ReactNode } from "react";
import { Card } from "./ui";

type ReferenceProps = { focusedField?: string; hasOpenings: boolean; values: Record<string, unknown> };
type Point = [number, number];

function InputReference({ children, note }: { children: ReactNode; note: string }) {
  return <Card className="min-w-0 space-y-2 p-4 sm:p-5">
    <h2 className="text-base font-semibold text-slate-900">Input reference</h2>
    <figure>
      {children}
      <figcaption className="mt-2 text-xs leading-relaxed text-slate-600">{note}</figcaption>
    </figure>
  </Card>;
}

function Dimension({ field, focusedField, from, to, label, at, rotate = 0 }: {
  field: string; focusedField?: string; from: Point; to: Point; label?: string; at?: Point; rotate?: number;
}) {
  const active = field === focusedField;
  const [x1, y1] = from;
  const [x2, y2] = to;
  const angle = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
  return <g data-reference-dimension={field} data-active={active} className={active ? "text-blue-700" : "text-slate-600"}>
    <g fill="none" stroke="currentColor" strokeWidth={active ? 1.8 : 1} strokeLinecap="round" strokeLinejoin="round">
      <path d={`M${x1} ${y1}L${x2} ${y2}`} />
      <path d="M-4 -2.5L0 0L-4 2.5" transform={`translate(${x1} ${y1}) rotate(${angle + 180})`} />
      <path d="M-4 -2.5L0 0L-4 2.5" transform={`translate(${x2} ${y2}) rotate(${angle})`} />
    </g>
    {label && at && <text x={at[0]} y={at[1]} textAnchor="middle" fill="currentColor" fontSize="12" fontWeight={active ? 700 : 500} transform={rotate ? `rotate(${rotate} ${at[0]} ${at[1]})` : undefined}>{label}</text>}
  </g>;
}

function BrickBlockReference({ focusedField, hasOpenings }: ReferenceProps) {
  const openingFocused = focusedField?.startsWith("openings.");
  return <InputReference note={hasOpenings ? "The wall shows a typical door or window opening. Dimensions are schematic." : "Dimensions are schematic. Add an opening deduction to see where a door or window is measured."}>
    <svg viewBox="0 0 360 308" role="img" aria-label="Wall and brick measurements, joint thickness, and door or window opening deductions" className="mx-auto block w-full max-w-[27rem]">
      <g stroke="#94a3b8" strokeWidth="1" strokeLinejoin="round">
        <path d="M66 53L94 36H300L272 53Z" fill="#f1f5f9" />
        <path d="M272 53L300 36V128L272 145Z" fill={focusedField === "thickness" ? "#dbeafe" : "#e2e8f0"} />
        <path d="M66 53H272V145H66Z" fill="#f8fafc" />
        <path d="M66 76H272M66 99H272M66 122H272M100 53V76M153 53V76M206 53V76M243 53V76M126 76V99M179 76V99M232 76V99M100 99V122M153 99V122M206 99V122M243 99V122M126 122V145M179 122V145M232 122V145" fill="none" stroke="#cbd5e1" />
        <path d="M272 76L300 59M272 99L300 82M272 122L300 105M108 53L136 36M160 53L188 36M213 53L241 36" fill="none" stroke="#cbd5e1" />
        <path d="M44 53H61M44 145H61M66 150V164M272 150V164" fill="none" stroke="#cbd5e1" />
      </g>
      <Dimension field="length" focusedField={focusedField} from={[66, 162]} to={[272, 162]} at={[169, 181]} label="Wall length" />
      <Dimension field="height" focusedField={focusedField} from={[44, 53]} to={[44, 145]} at={[29, 99]} label="Wall height" rotate={-90} />
      <Dimension field="thickness" focusedField={focusedField} from={[273, 43]} to={[301, 26]} at={[268, 17]} label="Wall thickness" />
      {hasOpenings && <g data-reference-opening="true">
        <rect x="135" y="78" width="73" height="54" rx="1" fill={openingFocused ? "#eff6ff" : "white"} stroke={openingFocused ? "#1d4ed8" : "#64748b"} strokeWidth={openingFocused ? 1.8 : 1.2} />
        <text x="171.5" y="99" textAnchor="middle" fontSize="11" fontWeight="600" fill={openingFocused ? "#1d4ed8" : "#475569"}>Opening</text>
        <Dimension field="openings.width" focusedField={focusedField} from={[143, 121]} to={[193, 121]} />
        <Dimension field="openings.height" focusedField={focusedField} from={[199, 86]} to={[199, 121]} />
      </g>}
      <path d="M20 193H340" stroke="#e2e8f0" />
      <text x="71" y="212" fill="#334155" fontSize="12" fontWeight="600">Brick / block</text>
      <g stroke="#94a3b8" strokeWidth="1" strokeLinejoin="round">
        <path d="M70 236L100 220H216L186 236Z" fill="#f1f5f9" />
        <path d="M186 236L216 220V258L186 274Z" fill={focusedField === "unitWidth" ? "#dbeafe" : "#e2e8f0"} />
        <path d="M70 236H186V274H70Z" fill="#f8fafc" />
        <path d="M51 236H65M51 274H65M70 279V289M186 279V289" fill="none" stroke="#cbd5e1" />
        <rect x="264" y="223" width="58" height="15" fill="#f8fafc" />
        <rect x="264" y="238" width="58" height="9" fill={focusedField === "joint" ? "#bfdbfe" : "#e2e8f0"} />
        <rect x="264" y="247" width="58" height="15" fill="#f8fafc" />
      </g>
      <Dimension field="unitLength" focusedField={focusedField} from={[70, 287]} to={[186, 287]} at={[128, 303]} label="Length" />
      <Dimension field="unitHeight" focusedField={focusedField} from={[51, 236]} to={[51, 274]} at={[37, 255]} label="Height" rotate={-90} />
      <Dimension field="unitWidth" focusedField={focusedField} from={[196, 278]} to={[226, 262]} at={[230, 295]} label="Width" />
      <Dimension field="joint" focusedField={focusedField} from={[333, 238]} to={[333, 247]} at={[293, 282]} label="Joint thickness" />
    </svg>
  </InputReference>;
}

type Mark = Omit<Parameters<typeof Dimension>[0], "focusedField">;
type Sketch = { title: string; note: string; geometry: ReactNode; marks?: Mark[]; height?: number };
const dim = (field: string, label: string, from: Point, to: Point, at: Point, rotate?: number): Mark => ({ field, label, from, to, at, rotate });
const choice = ({ values }: ReferenceProps, key: string, fallback: string) => typeof values[key] === "string" ? values[key] : fallback;
const ink = "#64748b";
const pale = "#f1f5f9";
const shade = "#e2e8f0";
const blue = "#dbeafe";
const blueInk = "#2563eb";
const caption = (text: string, x: number, y: number, active = false) => <text x={x} y={y} fill={active ? blueInk : "#334155"} stroke="none" textAnchor="middle" fontSize="12" fontWeight={active ? 700 : 500}>{text}</text>;
const panel = (makeSketch: (props: ReferenceProps) => Sketch) => function SketchReference(props: ReferenceProps) {
  const { title, note, geometry, marks = [], height = 218 } = makeSketch(props);
  return <InputReference note={note}>
    <svg viewBox={`0 0 360 ${height}`} role="img" aria-label={title} className="mx-auto block w-full max-w-[27rem]">
      {caption(title, 180, 17)}
      <g stroke={ink} strokeWidth="1.15" strokeLinejoin="round" fill="none">{geometry}</g>
      {marks.map((mark) => <Dimension key={mark.field} {...mark} focusedField={props.focusedField} />)}
    </svg>
  </InputReference>;
};

function volumeSketch(props: ReferenceProps, earth = false): Sketch {
  const shape = choice(props, "shape", "rectangle");
  const length = dim("length", "Length", [72, 166], [249, 166], [160, 185]);
  const width = dim("width", "Width", [256, 61], [305, 34], [302, 62]);
  const depth = dim("depth", earth ? "Depth" : "Depth / thickness", [56, 69], [56, 147], [39, 108], -90);
  const note = earth ? "Measure one pit, trench or fill section. Depths are vertical." : "Measure one member. Enter the number of identical members separately.";
  if (shape === "direct") return { title: "Direct volume", note: "Enter the known volume for one member in the selected units.", geometry: <>
    <path d="M117 90L155 66H242L204 90Z" fill={pale} /><path d="M204 90L242 66V124L204 148Z" fill={shade} />
    <path d="M117 90H204V148H117Z" fill={props.focusedField === "volume" ? blue : pale} />
    {caption("Volume per member", 180, 180, props.focusedField === "volume")}
  </> };
  if (shape === "circle") return { title: "Circular concrete member", note: "Measure the full diameter across the circular face and the axial height or length.", geometry: <>
    <path d="M106 67V139A74 20 0 0 0 254 139V67" fill={pale} /><ellipse cx="180" cy="67" rx="74" ry="20" fill={shade} />
  </>, marks: [dim("diameter", "Diameter", [107, 67], [253, 67], [180, 40]), dim("depth", "Axial height", [280, 67], [280, 139], [299, 103], -90)] };
  if (shape === "tapered") {
    const top = earth ? [74, 258] : [111, 221];
    const bottom = earth ? [111, 221] : [74, 258];
    const [tl, tr] = top as [number, number];
    const [bl, br] = bottom as [number, number];
    return { title: earth ? "Tapered pit or trench" : "Tapered concrete member", note: "Measure both rectangular faces and the vertical distance between them.", geometry: <>
      <path d={`M${tl} 71L${tl + 42} 44H${tr + 42}L${tr} 71Z`} fill={shade} />
      <path d={`M${tl} 71H${tr}L${br} 150H${bl}Z`} fill={pale} />
      <path d={`M${tr} 71L${tr + 42} 44L${br + 42} 123L${br} 150Z`} fill={blue} />
    </>, marks: [
      dim("topLength", "Top length", [tl, 63], [tr, 63], [(tl + tr) / 2, 37]),
      dim("topWidth", "Top width", [tr + 7, 62], [tr + 49, 35], [304, 26]),
      dim("length", "Bottom length", [bl, 165], [br, 165], [(bl + br) / 2, 187]),
      dim("width", "Bottom width", [br + 7, 153], [br + 49, 126], [301, 178]),
      dim("depth", "Height / depth", [54, 71], [54, 150], [36, 111], -90),
    ] };
  }
  const varying = shape === "varying";
  return { title: earth ? varying ? "Varying corner depths" : "Pit / trench / fill section" : "Rectangular concrete member", note: varying ? "D1–D4 are the vertical depths at the four corners of one rectangular patch." : note, geometry: <>
    <path d="M72 69L121 42H298L249 69Z" fill={earth ? blue : shade} />
    <path d="M72 69H249V147H72Z" fill={pale} />
    <path d="M249 69L298 42V120L249 147Z" fill={shade} />
    {varying && <><path d="M72 102L121 94L298 69L249 126Z" fill={blue} strokeDasharray="3 3" />
      {caption("D1", 82, 144)}{caption("D2", 238, 143)}{caption("D3", 287, 109)}{caption("D4", 130, 85)}</>}
  </>, marks: varying ? [length, width,
    dim("depth1", "", [73, 70], [73, 102], [0, 0]), dim("depth2", "", [248, 70], [248, 126], [0, 0]),
    dim("depth3", "", [297, 43], [297, 69], [0, 0]), dim("depth4", "", [122, 43], [122, 94], [0, 0]),
  ] : [length, width, depth] };
}

function surfaceSketch(props: ReferenceProps, kind: "plaster" | "paint" | "tile"): Sketch {
  const finish = choice(props, "finish", kind === "tile" ? "floor" : kind === "paint" ? "interior" : "internal");
  const tiling = kind === "tile";
  const plan = finish === "ceiling" || (tiling && finish !== "wall" && finish !== "skirting");
  const skirting = finish === "skirting";
  const direct = choice(props, "surface", "dimensions") === "area";
  const name = plan ? finish === "ceiling" ? "Ceiling plan" : "Floor area" : skirting ? "Skirting at the wall base" : `${finish === "exterior" || finish === "external" ? "Exterior wall" : "Wall"} face`;
  const note = tiling ? "Measure the covered surface and one tile. Enter the net area directly if exclusions have already been deducted."
    : "For identical faces, measure one face and enter the number of faces separately. Deduct door or window openings where applicable.";
  const focusedOpening = props.focusedField?.startsWith("openings.");
  const surfaceColor = ["area", "faces"].includes(props.focusedField ?? "") ? blue : pale;
  const marks = direct ? [] : [dim("length", "Length", [72, 138], [265, 138], [168, 157]), dim("width", plan ? "Width" : skirting ? "Skirting height" : "Height", skirting ? [56, 97] : [56, 42], [56, 122], [39, skirting ? 110 : 82], -90)];
  if (props.hasOpenings && !tiling) marks.push(dim("openings.width", "", [144, 103], [188, 103], [0, 0]), dim("openings.height", "", [196, 66], [196, 103], [0, 0]));
  if (kind === "plaster") marks.push(dim("thickness", "Plaster thickness", [263, 190], [283, 190], [270, 210]));
  if (tiling) marks.push(dim("tileLength", "Tile length", [127, 221], [200, 221], [164, 239]), dim("tileWidth", "Tile width", [216, 172], [216, 211], [235, 192], -90));
  return { title: name, note, height: tiling ? 250 : 224, marks, geometry: <>
    <path d="M72 42H265V122H72Z" fill={skirting ? "white" : surfaceColor} />
    {skirting && <path d="M72 97H265V122H72Z" fill={blue} />}
    {tiling && <path d={skirting ? "M118 97V122M168 97V122M216 97V122" : "M120 42V122M168 42V122M216 42V122M72 69H265M72 95H265"} stroke="#cbd5e1" />}
    {direct && caption("Net surface area", 169, props.hasOpenings ? 57 : 85, props.focusedField === "area")}
    {props.hasOpenings && !tiling && <g data-reference-opening="true">
      <rect x="136" y="61" width="68" height="49" fill={focusedOpening ? blue : "white"} stroke={focusedOpening ? blueInk : ink} />
      {caption("Opening", 167, 80, Boolean(focusedOpening))}
    </g>}
    {kind === "plaster" && <>
      <path d="M92 172H132V190H92Z M101 165H141V172H101Z" fill={props.focusedField === "faces" ? blue : pale} />
      {caption("Identical faces", 116, 207, props.focusedField === "faces")}
      <path d="M254 173H263V193H254Z" fill={shade} />
      <path d="M263 173H283V184H263Z" fill={props.focusedField === "thickness" ? blue : pale} />
    </>}
    {kind === "paint" && <>{caption("Coats per product", 180, 179)}
      {["Putty", "Primer", "Paint"].map((product, i) => {
        const field = `${product.toLowerCase()}Coats`;
        const active = field === props.focusedField;
        return <g key={field}><rect x={54 + i * 86} y="186" width="80" height="23" rx="2" fill={active ? blue : pale} stroke={active ? blueInk : "#cbd5e1"} />{caption(product, 94 + i * 86, 202, active)}</g>;
      })}</>}
    {tiling && <rect x="127" y="172" width="73" height="39" fill={blue} />}
  </> };
}

function steelSketch(props: ReferenceProps): Sketch {
  const mode = choice(props, "mode", "weight");
  if (mode === "slab") return { title: "Slab reinforcement plan", note: "Main bars run along the slab length. Distribution bars run across them. Measure spacing centre to centre.", geometry: <>
    <rect x="78" y="44" width="203" height="113" fill={pale} />
    <path d="M91 59H267M91 85H267M91 111H267M91 137H267" stroke={blueInk} strokeWidth="2" />
    <path d="M106 55V145M143 55V145M180 55V145M217 55V145M254 55V145" />
    {caption("Main bars →", 109, 201, props.focusedField === "spacing")}{caption("Distribution bars ↑", 241, 201, props.focusedField === "otherSpacing")}
  </>, marks: [dim("spacing", "Main spacing", [68, 59], [68, 85], [53, 82], -90), dim("otherSpacing", "Distribution spacing", [143, 168], [180, 168], [179, 184])] };
  if (mode === "rings") {
    const shape = choice(props, "ring", "rectangle");
    const ring = shape === "circle" ? "M118 67a38 38 0 1 0 0 76a38 38 0 1 0 0-76Z" : shape === "triangle" ? "M118 61L162 142H74Z" : shape === "diamond" ? "M118 60L165 105L118 150L71 105Z" : shape === "u" ? "M80 68V145H157V68" : shape === "square" ? "M78 66H157V145H78Z" : "M73 73H163V140H73Z";
    const widthField = shape === "circle" ? "ringDiameter" : shape === "square" ? "side" : shape === "triangle" ? "side1" : "width";
    const spacingField = choice(props, "spacingMode", "uniform") === "zones" ? "zones.spacing" : "spacing";
    return { title: "Ring / stirrup dimensions", note: "Cover is the distance from the concrete face to the outside of the ring. Spacing is measured along the member.", geometry: <>
      <rect x="61" y="52" width="114" height="105" fill={pale} />
      <path d={ring} stroke={blueInk} strokeWidth="2.5" />
      <path d="M205 82H330V133H205Z" fill={pale} />
      <path d="M213 82V133M247 82V133M281 82V133M315 82V133" stroke={blueInk} strokeWidth="2" />
      {caption("Along the member", 265, 159)}
    </>, marks: [dim("cover", "Cover", [62, 103], [75, 103], [41, 108]), dim(widthField, shape === "circle" ? "Diameter" : shape === "diamond" ? "Diagonal" : shape === "triangle" ? "Side length" : "Width", [72, 174], [163, 174], [118, 195]), dim(spacingField, "Spacing", [213, 66], [247, 66], [245, 50]),
      ...(shape === "rectangle" || shape === "u" || shape === "diamond" ? [dim("depth", shape === "diamond" ? "Diagonal" : "Depth", [183, 72], [183, 141], [193, 107], -90)] : []),
    ] };
  }
  const cutting = mode === "optimizer";
  return { title: "Steel bar measurements", note: cutting ? "Enter the cut length, diameter, grade and number of pieces for each group. Stock length is listed separately." : "Measure the cut length of one piece. Enter the diameter and number of identical bars separately.", geometry: <>
    {[70, 100, 130].map((y) => <g key={y}><rect x="70" y={y} width="218" height="12" rx="6" fill={pale} /><ellipse cx="282" cy={y + 6} rx="6" ry="6" fill={blue} /></g>)}
    {caption("Number of bars", 164, 48, props.focusedField === (cutting ? "cuts.quantity" : "pieces"))}
  </>, marks: [dim(cutting ? "cuts.length" : "cut", "Bar length", [70, 163], [288, 163], [180, 183]), dim(cutting ? "cuts.diameter" : "diameter", "Diameter", [304, 71], [304, 82], [321, 105])] };
}

function stairSketch(props: ReferenceProps): Sketch {
  const layout = choice(props, "layout", "straight");
  return { title: layout === "l" ? "L-shaped staircase" : layout === "dogleg" ? "Dog-legged staircase" : "Straight staircase", height: 300,
    note: "The section shows one flight. Measure the horizontal run without the landing and the waist thickness across the sloping slab.", geometry: <>
      <path d="M68 143H104V125H137V107H170V89H203V71H236V53H291V67H238L116 151H68Z" fill={pale} />
      <path d="M106 140L236 54L248 66L116 151Z" fill={props.focusedField === "waist" ? blue : shade} />
      <path d="M68 143H104V125H137V107H170V89H203V71H236V53H291" />
      {caption("Upper floor", 266, 42)}
      {caption("Tread", 148, 98)}
      {caption("Riser", 191, 116, props.focusedField === "riser")}
      <path d="M147 100V106M173 95L184 109" stroke="#94a3b8" />
      <g transform="translate(0 24)">
        <path d="M105 202H246V235H105Z" fill={pale} />
        <path d="M128 202V235M151 202V235M174 202V235M197 202V235M220 202V235" stroke="#cbd5e1" />
        {layout !== "straight" && <>
          <rect x="246" y="202" width="39" height="33" fill={props.focusedField?.startsWith("landing") ? "#bfdbfe" : blue} />
          {layout === "l" ? <path d="M246 169H285V202H246Z M246 181H285M246 192H285" fill={pale} />
            : <path d="M130 169H285V202H130Z M154 169V202M178 169V202M202 169V202M226 169V202M250 169V202" fill={pale} />}
          {caption("Landing", 267, 256, Boolean(props.focusedField?.startsWith("landing")))}
        </>}
        {caption("Plan", 163, 256)}
      </g>
    </>, marks: [
      dim("rise", "Floor-to-floor height", [44, 53], [44, 143], [27, 98], -90),
      dim("riser", "", [170, 89], [170, 107], [0, 0]),
      dim("run", "Horizontal run", [79, 168], [231, 168], [151, 186]),
      dim("waist", "Waist thickness", [210, 91], [219, 104], [271, 123]),
      dim("width", "Stair width", [93, 226], [93, 259], [77, 242], -90),
    ],
  };
}

function formworkSketch(props: ReferenceProps): Sketch {
  const member = choice(props, "member", "beam");
  const horizontal = Number(choice(props, "horizontal", member === "beam" || member === "slab" ? "1" : "0"));
  if (member === "circular") return { title: "Circular column formwork", note: "The curved face is the wrap around the column. Count circular ends only if they contact formwork.", geometry: <>
    <path d="M110 64V147A70 20 0 0 0 250 147V64" fill={Number(choice(props, "curved", "100")) > 0 ? blue : pale} />
    <ellipse cx="180" cy="64" rx="70" ry="20" fill={horizontal === 2 ? blue : pale} />
    {horizontal > 0 && <path d="M110 147A70 20 0 0 0 250 147" stroke={blueInk} strokeWidth="3" />}
    {caption("Curved contact", 180, 109, props.focusedField === "curved")}
    {caption("End contact", 180, 192, props.focusedField === "horizontal")}
  </>, marks: [dim("diameter", "Diameter", [111, 64], [249, 64], [180, 39]), dim("depth", "Height", [269, 64], [269, 147], [285, 105], -90)] };
  const faces = Number(choice(props, "lengthFaces", member === "slab" ? "0" : "2"));
  const ends = Number(choice(props, "widthFaces", member === "column" || member === "footing" ? "2" : "0"));
  const names = { beam: "Beam contact faces", column: "Rectangular column faces", slab: "Slab soffit and edges", footing: "Footing contact faces", wall: "Wall contact faces" };
  const title = names[member as keyof typeof names] ?? names.beam;
  const x = member === "column" ? 129 : 75;
  const end = member === "column" ? 214 : 257;
  const top = member === "column" || member === "wall" ? 58 : 85;
  const bottom = member === "slab" ? 113 : 146;
  return { title, note: member === "beam" ? "The default beam includes the bottom and two long sides. Highlighted faces indicate the selected contact types." : "Use the face selectors to count only surfaces that contact formwork. Blue indicates the selected contact types.", geometry: <>
    <path d={`M${x} ${top}L${x + 34} ${top - 20}H${end + 34}L${end} ${top}Z`} fill={horizontal === 2 ? blue : pale} />
    <path d={`M${x} ${top}H${end}V${bottom}H${x}Z`} fill={faces ? blue : pale} stroke={faces ? blueInk : ink} />
    <path d={`M${end} ${top}L${end + 34} ${top - 20}V${bottom - 20}L${end} ${bottom}Z`} fill={ends ? blue : shade} stroke={ends ? blueInk : ink} />
    {horizontal > 0 && <path d={`M${x} ${bottom}H${end}L${end + 34} ${bottom - 20}L${end} ${bottom + 13}H${x}Z`} fill={blue} stroke={blueInk} />}
    {caption("Long side", (x + end) / 2, (top + bottom) / 2 + 4, props.focusedField === "lengthFaces")}
    {caption("End", end + 45, bottom - 26, props.focusedField === "widthFaces")}
    {caption(member === "slab" || member === "beam" ? "Soffit (bottom)" : "Bottom contact", 177, 191, props.focusedField === "horizontal")}
  </>, marks: [dim("depth", "Depth / height", [57, top], [57, bottom], [41, (top + bottom) / 2], -90)] };
}

function landSketch(props: ReferenceProps): Sketch {
  const shape = choice(props, "shape", "square");
  const note = "Measure the plot on plan. Dimensions shown are schematic.";
  if (shape === "direct") return { title: "Direct area conversion", note: "Enter the surveyed area and select its unit. No side lengths are needed.", geometry: <>
    <rect x="94" y="50" width="171" height="112" fill={props.focusedField === "area" ? blue : pale} strokeDasharray="4 3" />
    {caption("Known area", 180, 111, props.focusedField === "area")}
  </> };
  if (shape === "circle") return { title: "Circular plot", note, geometry: <circle cx="180" cy="109" r="65" fill={pale} />,
    marks: [dim("radius", "Radius", [181, 109], [244, 109], [215, 97])] };
  if (shape === "triangle") return { title: "Triangular plot", note: "Measure the three boundary sides AB, BC and CA.", geometry: <path d="M68 156L182 46L278 156Z" fill={pale} />,
    marks: [dim("AB", "AB", [66, 144], [173, 40], [105, 84]), dim("BC", "BC", [195, 43], [284, 144], [251, 83]), dim("CA", "CA", [68, 171], [278, 171], [173, 189])] };
  if (shape === "trapezoid") return { title: "Trapezoidal plot", note: "Measure the parallel sides and the distance perpendicular to them. The other sides are optional for perimeter.", geometry: <>
    <path d="M65 156L112 55H236L281 156Z" fill={pale} />
    <path d="M171 147H180V156" />
  </>, marks: [dim("base", "First parallel side", [112, 46], [236, 46], [175, 36]), dim("otherBase", "Second parallel side", [65, 170], [281, 170], [173, 189]), dim("height", "Height", [171, 56], [171, 155], [196, 105])] };
  if (shape === "quad") return { title: "Irregular four-sided plot", note: "Enter the four boundary sides in order. The measured diagonal AC must lie inside the plot.", geometry: <>
    <path d="M65 124L121 45L281 82L243 156Z" fill={pale} />
    <path d="M65 124L281 82" stroke={blueInk} strokeDasharray="4 3" />
    {caption("A", 52, 124)}{caption("B", 112, 43)}{caption("C", 293, 82)}{caption("D", 247, 173)}
  </>, marks: [dim("AB", "AB", [62, 110], [109, 46], [72, 71]), dim("BC", "BC", [134, 37], [277, 71], [211, 43]),
    dim("CD", "CD", [290, 95], [256, 156], [289, 129]), dim("DA", "DA", [67, 138], [233, 167], [143, 171]),
    dim("diagonal", "Internal diagonal AC", [79, 121], [269, 84], [178, 96]),
  ] };
  const square = shape === "square";
  const x = square ? 120 : 74, end = square ? 240 : 277;
  return { title: square ? "Square plot" : "Rectangular plot", note, geometry: <rect x={x} y="44" width={end - x} height="120" fill={pale} />,
    marks: [dim(square ? "side" : "length", square ? "Side length" : "Length", [x, 179], [end, 179], [(x + end) / 2, 197]),
      ...(square ? [] : [dim("width", "Width", [59, 44], [59, 164], [42, 104], -90)])] };
}

export const calculatorInputReferences: Partial<Record<string, ComponentType<ReferenceProps>>> = {
  concrete: panel(volumeSketch),
  steel: panel(steelSketch),
  brick: BrickBlockReference,
  plaster: panel((props) => surfaceSketch(props, "plaster")),
  tile: panel((props) => surfaceSketch(props, "tile")),
  paint: panel((props) => surfaceSketch(props, "paint")),
  earthwork: panel((props) => volumeSketch(props, true)),
  staircase: panel(stairSketch),
  formwork: panel(formworkSketch),
  land: panel(landSketch),
};
