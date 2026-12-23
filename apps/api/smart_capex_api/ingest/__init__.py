"""Import of a radio network: site lists, antenna settings and KPI exports.

``tables`` reads the files, ``columns`` recognises their columns, ``kpi`` and
``sites`` clean them, ``build`` puts them together and checks the result, and
``store`` keeps the files and runs the work outside the API process.
"""
