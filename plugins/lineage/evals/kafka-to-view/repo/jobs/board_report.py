"""Writes the weekly revenue file for the board."""
import csv


def export(conn, path):
    rows = conn.execute("SELECT order_date, revenue FROM reporting.daily_revenue ORDER BY order_date")
    with open(path, "w", newline="") as f:
        csv.writer(f).writerows(rows)
