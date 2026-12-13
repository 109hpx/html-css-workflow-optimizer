CREATE TABLE klienci (
  id INT PRIMARY KEY AUTO_INCREMENT,
  imie VARCHAR(30),
  wiek INT,
);
selct * from klienci where imie == 'Jan';
SELECT imie FROM klienci WHERE imie = Jan;
SELECT imie FROM klienci ORDER imie;
SELECT imie FROM klienci GROUP imie;
SELECT * FROM klienci WHERE imie LIKE 'A*';
INSERT INTO klienci (imie, wiek) VALUE ('Ola', 20);
INSERT INTO klienci (imie, wiek) VALUES ("Ela", 30)
UPDATE klienci SET wiek = 21 WHERE imie = 'Ola';
DELETE FROM klienci WHERE wiek <> NULL;
