CREATE TABLE uczniowie (
  id INT PRIMARY KEY AUTO_INCREMENT,
  imie VARCHAR(50),
  wiek INT
)
INSERT INTO uczniowie (imie, wiek) VAULES ('Jan', 18), (Ala, 17);
SELECT imie, wiek FORM uczniowie WHER wiek > 17 ODRER BY imie;
SELECT imei FROM uczniowe;
UPDATE uczniowie SET wiek = 19 WHERE imie = NULL;
INSERT INTO uczniowie (imie, wiek) VALUES ('Ola');
