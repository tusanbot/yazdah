"use client";
type Props = { className?: string };

/** Original vector artwork shared by the live penalty arena and replay. */
export default function PenaltyGoalkeeper({ className = "" }: Props) {
  return (
    <svg className={className} viewBox="0 0 100 140" role="img" aria-label="دروازه‌بان در حال آماده‌باش و شیرجه">
      <defs>
        <linearGradient id="keeper-kit" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#fff0a8"/><stop offset=".48" stopColor="#d8a83f"/><stop offset="1" stopColor="#78501e"/></linearGradient>
        <linearGradient id="keeper-glove" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#f8fff0"/><stop offset=".55" stopColor="#9fe0bb"/><stop offset="1" stopColor="#397e5c"/></linearGradient>
        <linearGradient id="keeper-skin" x1="0" x2="1"><stop offset="0" stopColor="#9b6244"/><stop offset=".5" stopColor="#f0c49b"/><stop offset="1" stopColor="#a66d4e"/></linearGradient>
      </defs>
      <ellipse cx="50" cy="135" rx="25" ry="4" fill="#06150f" opacity=".55"/>
      <g className="keeper-legs" stroke="#152b22" strokeWidth="5" strokeLinecap="round" fill="none"><path d="M43 99 L34 126 L25 131"/><path d="M58 99 L67 125 L77 130"/></g>
      <path d="M31 91 Q50 84 69 91 L65 108 Q50 115 35 108Z" fill="#263d31" stroke="#e8c66c" strokeWidth="2"/>
      <path d="M34 43 Q50 36 66 43 L72 91 Q50 101 28 91Z" fill="url(#keeper-kit)" stroke="#fff0b5" strokeWidth="2"/>
      <path d="M43 49 L50 59 L57 49 L61 88 L39 88Z" fill="#f7e6a3" opacity=".75"/>
      <path d="M42 43 Q50 37 58 43 L57 50 L50 56 L43 50Z" fill="#263e31"/>
      <g className="keeper-arm keeper-arm-left"><path d="M34 49 Q25 51 20 61 L11 43" fill="none" stroke="#b17e35" strokeWidth="13" strokeLinecap="round"/><path d="M34 49 Q25 51 20 61 L11 43" fill="none" stroke="url(#keeper-kit)" strokeWidth="9" strokeLinecap="round"/><path d="M5 38 Q0 32 5 25 L12 18 Q18 15 21 21 L25 29 Q27 36 20 42 L13 48 Q7 47 5 38Z" fill="url(#keeper-glove)" stroke="#efffe9" strokeWidth="2"/><path d="M7 25 L2 17 M13 22 L11 13 M19 25 L22 17" stroke="#d8f6df" strokeWidth="3" strokeLinecap="round"/><path d="M8 36 L20 28" stroke="#347b58" strokeWidth="2.5"/></g>
      <g className="keeper-arm keeper-arm-right"><path d="M66 49 Q75 51 80 61 L89 43" fill="none" stroke="#b17e35" strokeWidth="13" strokeLinecap="round"/><path d="M66 49 Q75 51 80 61 L89 43" fill="none" stroke="url(#keeper-kit)" strokeWidth="9" strokeLinecap="round"/><path d="M95 38 Q100 32 95 25 L88 18 Q82 15 79 21 L75 29 Q73 36 80 42 L87 48 Q93 47 95 38Z" fill="url(#keeper-glove)" stroke="#efffe9" strokeWidth="2"/><path d="M93 25 L98 17 M87 22 L89 13 M81 25 L78 17" stroke="#d8f6df" strokeWidth="3" strokeLinecap="round"/><path d="M92 36 L80 28" stroke="#347b58" strokeWidth="2.5"/></g>
      <path d="M39 14 Q40 2 51 3 Q63 4 63 17 L60 29 Q56 37 49 37 Q40 35 38 25Z" fill="url(#keeper-skin)" stroke="#5c392b" strokeWidth="1.5"/>
      <path d="M38 17 Q38 3 51 2 Q64 3 64 16 L59 13 Q50 8 42 15Z" fill="#18251e"/>
      <path d="M45 24 L48 24 M55 24 L58 24" stroke="#35251d" strokeWidth="2" strokeLinecap="round"/><path d="M47 31 Q51 34 55 31" fill="none" stroke="#8c4f3d" strokeWidth="1.5" strokeLinecap="round"/>
      <path d="M40 43 L50 51 L60 43" fill="none" stroke="#fff2c3" strokeWidth="2"/>
    </svg>
  );
}