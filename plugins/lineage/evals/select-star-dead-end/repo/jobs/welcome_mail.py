def recipients(conn):
    return conn.execute("SELECT email FROM mart.customers WHERE created_at > now() - interval '1 day'")
