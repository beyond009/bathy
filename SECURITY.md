# Security

Please report vulnerabilities privately, through **Security → Report a vulnerability** on this
repository (GitHub private advisories), not in a public issue. We aim to answer within a week.

Areas of most interest: the indicator module loader in `chart-compute` (modules are untrusted
WebAssembly: memory limits, timeouts and validation are meant to contain them) and anything
that lets data passed to the engine run code or reach the network.
