# Proof that C(36,6,2) ≥ 44

`Supplementary_Data_2_lower_bound_36_6.zip` is Supplementary Data 2 of the Multiarrangement paper, which is under review. It holds the written proof (`PROOF.md`), the list of the 45 SAT cases (`CASES.md`) and the code that generates their formulas (CNF).

The 45 DRAT proofs are on Zenodo: [10.5281/zenodo.23436169](https://doi.org/10.5281/zenodo.23436169).

## Check it

Unpack the archive, then run this inside `lower_bound_36_6/` with Python 3.10 or later:

```
pip install numpy scipy sympy python-sat
python regenerate_cnfs.py
```

This writes all 45 formulas (about 0.5 GB) and compares each one with its recorded SHA-256 hash. The formula

    results/lower2/reencoding_audit/<case>/<variant>.cnf

belongs to the proof with the same names in the Zenodo archive:

    proofs/<case>/<variant>.drat.bin

To check one proof, with the Zenodo archive unpacked as `drat_proofs/` in the same folder:

```
python check_drat.py results/lower2/reencoding_audit/d111111_g34/highpreface_unary.cnf drat_proofs/proofs/d111111_g34/highpreface_unary.drat.bin
```

## Archive details

SHA-256: `ba0bbc71815c7aead96ccbd35b8d9da0ef7d0e96b7f7a2ae4657cfa57558caae`

The archive includes covering data from the La Jolla Coverings Repository v1.2 by Daniel Gordon ([10.5281/zenodo.19735294](https://doi.org/10.5281/zenodo.19735294), CC BY 4.0), as `ljcr_coverdata_v1.2.json`.
