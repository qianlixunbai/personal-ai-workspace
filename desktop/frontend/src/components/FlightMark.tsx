// The small workspace mark and the full welcome illustration share the same folds.
export function FlightMark({ welcome = false }: { welcome?: boolean }) {
  return <svg className={welcome ? 'flight-art' : 'flight-mark'} viewBox={welcome ? '0 0 276 126' : '90 12 110 100'} fill="none" aria-hidden="true">
    {welcome && <>
      <path d="M6 92C32 64 80 76 72 98S26 93 62 69Q77 59 101 60" stroke="#88aafa" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="4 6"/>
      <path d="M193 85q23 0 42-18" stroke="#a5bffc" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="3 6"/>
      <path d="M78 16q0 10 10 10-10 0-10 10 0-10-10-10 10 0 10-10M223 31q0 7 7 7-7 0-7 7 0-7-7-7 7 0 7-7" fill="#6993ff"/>
      <path d="M205 91q0 12 12 12-12 0-12 12 0-12-12-12 12 0 12-12" fill="#a6bcff"/>
      <circle cx="109" cy="107" r="3" fill="#7497fa"/><circle cx="255" cy="57" r="3" fill="#b2cdff"/><circle cx="39" cy="46" r="2.5" fill="#84aaff"/>
    </>}
    <path fill="#315eea" d="M94 54 197 15l-28 92-32-28-13 19-3-32Z"/>
    <path fill="#90b7ff" d="m94 54 103-39-76 51Z"/>
    <path fill="#183da9" d="m121 66 76-51-73 83Z"/>
    <path fill="#7da7ff" d="m124 98 8-25 19-9Z"/>
    <path fill="#477afa" d="M132 73 197 15l-28 92Z"/>
    <path fill="#315eea" d="M132 73 197 15l-47 75Z"/>
  </svg>
}
