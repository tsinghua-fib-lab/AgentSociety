/** Decorative street grid with three agent trajectories. All geometry stays local. */
function District({ x, y, height }: { x: number, y: number, height: number }) {
    const z = -height;
    return (
        <g transform={`translate(${x} ${y})`} stroke="#779fcd" strokeWidth=".8" strokeLinejoin="round">
            <path d="M0 -25 49 0 0 25 -49 0Z" fill="#234e7a" />
            <path d={`M-35 0 V${z} l35 18 V18Z`} fill="#255787" />
            <path d={`M35 0 V${z} l-35 18 V18Z`} fill="#173d67" />
            <path d={`M0 ${z - 18} l35 18 -35 18 -35 -18Z`} fill="#457aa7" />
            {Array.from({ length: Math.floor(height / 10) }, (_, i) => (
                <path key={i} d={`M-30 ${z + 8 + i * 10} l25 13 m10 0 l25 -13`} opacity=".8" />
            ))}
        </g>
    );
}

const buildings = [
    [12, 36, 22, 12, 30],
    [30, 24, 74, 32, 16],
    [18, 66, 116, 48, 30],
    [28, 32, 44, 70, 12],
    [10, 24, 18, 32, 12],
];

const routes = [
    { d: 'M84 206 246 125 408 206 570 125', color: '#b1d9ff', x: 408, y: 206 },
    { d: 'M30 287 192 206 300 260 462 179', color: '#65eee1', x: 192, y: 206 },
    { d: 'M138 341 246 287 354 341 516 260', color: '#ffcb75', x: 354, y: 341 },
];

export default function City() {
    return (
        <svg className="city" viewBox="0 0 600 455" aria-hidden="true">
            <path d="M300 71 588 215 300 359 12 215Z" fill="#102e50" stroke="#477aaa" strokeWidth="1.5" />
            {buildings.map((row, i) => row.map((height, j) =>
                <District key={i + '-' + j} x={300 + (j - i) * 54} y={107 + (j + i) * 27} height={height} />
            ))}
            {routes.map(({ d, color, x, y }) => (
                <g key={d} fill={color}>
                    <path d={d} stroke="#102848" strokeWidth="6" fill="none" opacity=".6" />
                    <path d={d} stroke={color} strokeWidth="3" fill="none" />
                    <circle cx={x} cy={y} r="15" fillOpacity=".25" />
                    <circle cx={x} cy={y} r="6" stroke="#102848" strokeWidth="2" />
                    <path d={`M${x} ${y} v-38`} stroke={color} strokeDasharray="4 3" />
                    <circle cx={x} cy={y - 48} r="19" stroke={color} fill="#112848" strokeWidth="2" />
                    <circle cx={x} cy={y - 54} r="5" />
                    <path d={`M${x - 10} ${y - 40} a10 9 0 0 1 20 0Z`} />
                </g>
            ))}
        </svg>
    );
}
